import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  DecisionKind,
  ghCli,
  hostLiveRedDeps,
  leadBriefText,
  leadInput,
  liveRedMains,
  type LoadSignals,
  MERGING,
  NO_WHY,
  oldQueueHolds,
  projectStopped,
  QueueStatus,
  readBriefItem,
  readInputs,
  readRedStreaks,
  RED_MAIN_KINDS,
  RELEASE_KINDS,
  RELEASING,
  saveRedStreaks,
  sqlRedStore,
  tick,
  tickCli as main,
  WATCHING,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"
import { start } from "@server/engine-runs/lifecycle.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { onAccount } from "./engine-groups.ts"
import { hintsDuring } from "./engine-hints.ts"
import {
  BETWEEN,
  BUSY,
  capped,
  deps,
  focusAndSeed,
  FOR_FOCUS,
  github,
  held,
  items,
  leftRow,
  livePassInputs,
  liveShop,
  loadHolds,
  meta,
  NOW,
  OKO,
  oldItem,
  open,
  OPEN_PULL,
  ownCeiling,
  ownPause,
  ownUsage,
  P1,
  pipeline,
  planned,
  project,
  queueRows,
  readsNamedPulls,
  ready,
  release,
  rowsOf,
  run,
  SEED,
  SHOP,
  START,
  STARTS,
  watch,
  WATCHED,
  WHY,
  withFreshSchema,
  withSchema,
} from "./engine-queue-fixture.ts"

const RED_MAINS_MIGRATION = `2026_12_16_0026_tick_red_mains.sql`
const RELEASES_MIGRATION = `2026_12_16_0028_tick_releases.sql`
const SEED_4 = {
  number: 4,
  state: `open`,
  repository_url: `https://api.github.com/repos/acme/seed`,
}
const through = (n: number) => `${WHY}; new work held, ${n} finishing run(s) let through`

/** Mirrors a red main of `repo`, as the old engine's `red_mains` row reads now. */
const redMain = (sql: postgres.Sql, repo: string, pipeline: number, fix: string | null = null) =>
  sql`INSERT INTO engine_red_mains (repo, pipeline, issue) VALUES (${repo}, ${pipeline}, ${fix})
    ON CONFLICT (repo) DO UPDATE SET pipeline = excluded.pipeline, issue = excluded.issue`

/** Adds an old queue item with one pending merge of `pr`. */
const pendingMerge = (sql: postgres.Sql, ref: string, pr: string, status = `queued`) =>
  oldItem(sql, ref, { status, merges: [{ pr }] })

/** The pass's red-main rows, in order. */
const redRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => RED_MAIN_KINDS.includes(kind as DecisionKind))

const redKinds = async (sql: postgres.Sql) => (await redRows(sql)).map(([kind]) => kind)
const heldItems = async (sql: postgres.Sql) =>
  (await redRows(sql)).filter(([kind]) => kind === HOLD).map(([, ref]) => ref)
const streaks = (sql: postgres.Sql) =>
  sql`SELECT repo, pipeline, issue FROM tick_red_mains ORDER BY repo`
const RED = `main of ${SHOP} is red (pipeline 7)`
const HOLD = DecisionKind.WouldHoldMerge
const FILE = DecisionKind.WouldFileFix
const ALERT = DecisionKind.WouldAlert
const RELEASE = DecisionKind.WouldRelease

Deno.test(`a red main holds an item with a pending merge there, not one in a green repository`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await pendingMerge(sql, `${SHOP}#2`, `acme/seed#12`)
    await tick(deps(sql, github(P1(1), P1(2))))
    expect(await redRows(sql)).toEqual([
      [FILE, null, `would file a fix issue: ${RED}`],
      [ALERT, null, `would alert: ${RED}`],
      [HOLD, `${SHOP}#1`, `held merge of ${SHOP}#11: ${RED}`],
    ])
    // The hold is an extra row: the item keeps the skip the old tick's merge gives it.
    expect(await held(sql)).toContainEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
  })
})

Deno.test(`only queued and waiting items with readable merges are held`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`, `waiting`)
    await pendingMerge(sql, `${SHOP}#2`, `${SHOP}#12`, `done`)
    await oldItem(sql, `${SHOP}#3`, { merges: { pr: `${SHOP}#13` } })
    await tick(deps(sql, github()))
    expect(await heldItems(sql)).toEqual([`${SHOP}#1`])
  })
})

Deno.test(`the item whose issue is the streak's fix issue is not held`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await pendingMerge(sql, `${SHOP}#2`, `${SHOP}#12`)
    await tick(deps(sql, github(P1(1), P1(2))))
    expect(await heldItems(sql)).toEqual([`${SHOP}#2`])
  })
})

Deno.test(`two passes on one streak record one fix and one alert decision and two holds`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await tick(deps(sql, github(P1(1))))
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, HOLD, HOLD])
  })
})

Deno.test(`main going green and red again on a new pipeline records a second streak`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await tick(deps(sql, github(P1(1))))
    await sql`DELETE FROM engine_red_mains`
    await tick(deps(sql, github(P1(1))))
    expect(await streaks(sql)).toEqual([])
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE])
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE])
    await redMain(sql, SHOP, 8)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE, FILE, ALERT])
  })
})

Deno.test(`a fix issue the mirror shows later joins the streak with no new decision`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await tick(deps(sql, github(P1(1))))
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT])
    expect(await streaks(sql)).toEqual([{ repo: SHOP, pipeline: 7, issue: `${SHOP}#90` }])
  })
})

Deno.test(`a fix issue replaced on the same pipeline records a second streak`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await tick(deps(sql, github(P1(1))))
    await redMain(sql, SHOP, 7, `${SHOP}#91`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, FILE, ALERT])
  })
})

Deno.test(`a streak's start moves with a new pipeline and stays with a new fix issue`, async () => {
  await withSchema(async (sql) => {
    const old = new Date(`2026-11-01T00:00:00.000Z`)
    await sql`INSERT INTO tick_red_mains (repo, pipeline, issue, since)
      VALUES (${SHOP}, 7, ${`${SHOP}#90`}, ${old})`
    const save = (pipeline: number, issue: string) =>
      sql.begin(async (tx) =>
        saveRedStreaks(
          tx,
          { write: [{ repo: SHOP, pipeline, issue }], remove: [] },
          await readRedStreaks(tx),
        )
      )
    const since = async () => (await sql`SELECT since FROM tick_red_mains`)[0].since as Date
    await save(7, `${SHOP}#91`)
    expect(await since()).toEqual(old)
    await save(8, `${SHOP}#91`)
    expect((await since()).getTime()).toBeGreaterThan(old.getTime())
  })
})

Deno.test(`a paused pass records no red-main row and leaves tick_red_mains untouched`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `paused`, `owner away`)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    // A recorded streak the mirror no longer shows would be deleted by a pass that is not paused.
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES ('acme/seed', 3)`
    await tick(deps(sql, github(P1(1))))
    expect(await redRows(sql)).toEqual([])
    expect(await streaks(sql)).toEqual([{ repo: `acme/seed`, pipeline: 3, issue: null }])
  })
})

Deno.test(`a pass stopped by the ceiling still records the hold`, async () => {
  const stops: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
  ]
  for (const [reason, arrange] of stops) {
    await withSchema(async (sql) => {
      await ready(sql)
      await arrange(sql)
      await redMain(sql, SHOP, 7)
      await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
      await tick(deps(sql, github(P1(1))))
      expect(await held(sql)).toEqual([
        [FILE, null, `would file a fix issue: ${RED}`],
        [ALERT, null, `would alert: ${RED}`],
        [HOLD, `${SHOP}#1`, `held merge of ${SHOP}#11: ${RED}`],
        [DecisionKind.Stopped, null, reason],
      ])
    })
  }
})

Deno.test(`a streak seeded by the migration records no fix or alert decision`, async () => {
  await withFreshSchema(async (sql) => {
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await applyMigrations(sql, migrationNames().filter((name) => name >= RED_MAINS_MIGRATION))
    await ready(sql)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([HOLD])
  }, migrationNames().filter((name) => name < RED_MAINS_MIGRATION))
})

Deno.test(`a pass that fails records no streak, so the next pass still decides it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    const failing = github(P1(1))
    failing.failing.add(SHOP)
    expect((await main([], deps(sql, failing))).code).toBe(1)
    expect(await streaks(sql)).toEqual([])
    expect(await redRows(sql)).toEqual([])
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT])
  })
})

Deno.test(`a live project's red main is recorded from GitHub and the shadow tick leaves its row alone`, async () => {
  await withSchema(async (sql) => {
    const SEED = `acme/seed`
    await ready(sql)
    await project(sql, SEED, 2, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    // The mirror shows shop red and nothing for seed, which a shadow step would take for green.
    await redMain(sql, SHOP, 7)
    const fake = github(P1(1))
    fake.issues.set(SEED, [])
    const url = `https://ci.example.com/repos/19/pipeline/12/1`
    const red = {
      oid: `a`.repeat(40),
      state: `FAILURE`,
      contexts: [{ context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: url }],
    }
    fake.mainCommits.set(SEED, [red])
    fake.mainCommits.set(SHOP, [red])
    const step = () => liveRedMains(hostLiveRedDeps(sql, ghCli(fake.exec), () => {}))
    await step()
    const rows = () => sql`SELECT repo, pipeline, issue FROM tick_red_mains ORDER BY repo`
    expect(await rows()).toEqual([{ repo: SEED, pipeline: 12, issue: `${SEED}#1` }])
    await tick(deps(sql, fake))
    await step()
    expect(await rows()).toEqual([
      { repo: SEED, pipeline: 12, issue: `${SEED}#1` },
      { repo: SHOP, pipeline: 7, issue: null },
    ])
    expect(fake.calls.filter((call) => call[2] === `create`).map((call) => call[4])).toEqual([SEED])
  })
})

Deno.test(`a red-main claim, issue set and removal that change a row announce one change each, and a read or a conflict none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const store = sqlRedStore(sql)
    const claim = { repo: SEED, pipeline: 12, issue: null }
    const hints = (act: () => Promise<unknown>) => hintsDuring(sql, schema, act)
    expect(await hints(() => store.claim(claim))).toEqual([1])
    expect(await hints(() => store.claim(claim))).toEqual([])
    expect(await hints(() => store.read(SEED))).toEqual([])
    expect(await hints(() => store.setIssue(SEED, `${SEED}#1`))).toEqual([1])
    expect(await hints(() => store.setIssue(SHOP, `${SHOP}#1`))).toEqual([])
    expect(await hints(() => store.remove(SEED))).toEqual([1])
    expect(await hints(() => store.remove(SEED))).toEqual([])
  })
})

const history = (sql: postgres.Sql) =>
  sql`SELECT repo, pipeline, issue, ended_at IS NOT NULL AS ended FROM red_main_streaks
    ORDER BY started_at`

Deno.test(`a live red main's claim, fix issue and removal are one ended streak in the history`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    await store.claim({ repo: SEED, pipeline: 12, issue: null })
    expect(await history(sql)).toEqual([{ repo: SEED, pipeline: 12, issue: null, ended: false }])
    await store.setIssue(SEED, `${SEED}#1`)
    await store.remove(SEED)
    expect(await history(sql)).toEqual([{
      repo: SEED,
      pipeline: 12,
      issue: `${SEED}#1`,
      ended: true,
    }])
  })
})

Deno.test(`recent fix issues are the open streak's and those of streaks ended in the last 24 hours, newest first`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    const streak = async (repo: string, issue: string | null, end: boolean) => {
      await store.claim({ repo, pipeline: 12, issue })
      if (end) await store.remove(repo)
    }
    await streak(SEED, `${SEED}#1`, true)
    await sql`UPDATE red_main_streaks SET started_at = now() - INTERVAL '26 hours',
      ended_at = now() - INTERVAL '25 hours'`
    await streak(SEED, `${SEED}#2`, true)
    await streak(SEED, null, true)
    await streak(SHOP, `${SHOP}#3`, false)
    await streak(SEED, `${SEED}#4`, false)
    expect(await store.recentIssues(SEED)).toEqual([`${SEED}#4`, `${SEED}#2`])
  })
})

Deno.test(`claiming a live red main twice keeps one open streak`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    await store.claim({ repo: SEED, pipeline: 12, issue: null })
    await store.claim({ repo: SEED, pipeline: 13, issue: null })
    expect(await history(sql)).toEqual([{ repo: SEED, pipeline: 12, issue: null, ended: false }])
  })
})

Deno.test(`a live red main's failed checks are written, updated and read back, none by default`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    const red = { context: `ci/woodpecker/cron/ci`, commit: `a`.repeat(40), url: null }
    await store.claim({ repo: SEED, pipeline: 12, issue: null }, [red])
    expect((await store.read(SEED))?.failed).toEqual([red])
    const linked = { ...red, url: `https://ci.example.com/repos/19/pipeline/1203/1` }
    await store.setFailed(SEED, [linked, red])
    expect((await store.read(SEED))?.failed).toEqual([linked, red])
    // As the shadow tick writes a row, without the column.
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES (${SHOP}, 3)`
    expect((await store.read(SHOP))?.failed).toEqual([])
  })
})

Deno.test(`a live repository that turns red again after green has two streaks, the first ended`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    await store.claim({ repo: SEED, pipeline: 12, issue: null })
    await store.remove(SEED)
    await store.claim({ repo: SEED, pipeline: 14, issue: null })
    expect(await history(sql)).toEqual([
      { repo: SEED, pipeline: 12, issue: null, ended: true },
      { repo: SEED, pipeline: 14, issue: null, ended: false },
    ])
  })
})

Deno.test(`removing a repository with no red main changes no streak`, async () => {
  await withSchema(async (sql) => {
    const store = sqlRedStore(sql)
    await store.claim({ repo: SEED, pipeline: 12, issue: null })
    await store.remove(SHOP)
    await store.setIssue(SHOP, `${SHOP}#1`)
    expect(await history(sql)).toEqual([{ repo: SEED, pipeline: 12, issue: null, ended: false }])
  })
})

Deno.test(`a shadow red main stays one open streak through a new pipeline and ends when it is removed`, async () => {
  await withSchema(async (sql) => {
    const save = (
      write: { repo: string; pipeline: number; issue: string | null }[],
      remove: string[] = [],
    ) => sql.begin(async (tx) => saveRedStreaks(tx, { write, remove }, await readRedStreaks(tx)))
    await save([{ repo: SHOP, pipeline: 7, issue: null }])
    await save([{ repo: SHOP, pipeline: 8, issue: `${SHOP}#90` }])
    expect(await history(sql)).toEqual([{
      repo: SHOP,
      pipeline: 7,
      issue: `${SHOP}#90`,
      ended: false,
    }])
    await save([], [SHOP])
    expect(await history(sql)).toEqual([{
      repo: SHOP,
      pipeline: 7,
      issue: `${SHOP}#90`,
      ended: true,
    }])
    await save([], [SHOP])
    expect(await history(sql)).toHaveLength(1)
  })
})

Deno.test(`a held pass lets a merge_after or merge_stopped item through and holds a plain one`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await oldItem(sql, `${SHOP}#3`)
    await tick(deps(sql, github(P1(1), P1(2), P1(3)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SHOP}#3`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, through(2)],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`${SHOP}#1`, `${SHOP}#2`])
  })
})

Deno.test(`a full project starts a merge_after item, in a held pass too, but not merge_stopped alone`, async () => {
  for (const load of [signals(0, 0), BUSY]) {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await run(sql)
      await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
      await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
      const result = await tick(deps(sql, github(P1(1), P1(2)), load))
      expect((await held(sql)).slice(0, 2)).toEqual([
        [DecisionKind.WouldStart, `${SHOP}#1`, START],
        [DecisionKind.Skipped, `${SHOP}#2`, `shop has 2 of 1 lead runs`],
      ])
      // The starter's brief names it a merge run from this flag.
      expect(result?.decisions.find((d) => d.issue === `${SHOP}#1`)?.mergeRun).toBe(true)
    })
  }
})

Deno.test(`an item that finishes a merge counts against the cap of a held pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SHOP}#2`, capped(1, 1)],
      [DecisionKind.Stopped, null, through(1)],
    ])
  })
})

Deno.test(`a held pass lets a waiting merge item through only when it would be queued again`, async () => {
  for (
    const [state, expected] of [
      [`CLOSED`, [DecisionKind.WouldStart, `${SHOP}#1`, START]],
      [`OPEN`, [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`]],
    ] as const
  ) {
    await withSchema(async (sql) => {
      await ready(sql)
      await oldItem(sql, `${SHOP}#1`, {
        status: `waiting`,
        waitsOn: [`acme/seed#4`],
        mergeStopped: true,
      })
      const fake = github(P1(1))
      fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state })
      await tick(deps(sql, fake, BUSY))
      expect((await held(sql))[0]).toEqual(expected)
    })
  }
})

Deno.test(`an item that finishes a merge starts past open blockers and "Needs first"`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await oldItem(sql, `${SHOP}#3`)
    const fake = github(P1(1), P1(2), P1(3), issue(11))
    for (const n of [1, 2, 3]) {
      fake.blockedBy.set(`${SHOP}#${n}`, [SEED_4])
      fake.views.set(`${SHOP}#${n}`, {
        ...fake.view(P1(n), SHOP),
        body: `Needs first: #11`,
      })
    }
    const result = await tick(deps(sql, fake))
    const rows = result!.decisions.filter((d) => d.issue !== `${SHOP}#11`)
      .map((d) => [d.kind, d.issue])
    expect(rows).toContainEqual([DecisionKind.WouldStart, `${SHOP}#1`])
    expect(rows).toContainEqual([DecisionKind.WouldStart, `${SHOP}#2`])
    const asked = fake.calls.filter((argv) => argv.some((arg) => arg.includes(`blocked_by`)))
      .map((argv) => argv[2])
    expect(asked.filter((path) => /issues\/[12]\//.test(path))).toEqual([])
    const row = (await items(sql)).find((item) => item.issue === `${SHOP}#3`)
    expect(row?.status).toBe(QueueStatus.Waiting)
  })
})

Deno.test(`an item that finishes a merge starts past an open pull request it names`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body: `Base PR: #20` })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    const result = await tick(deps(sql, fake))
    expect(result!.decisions.map((d) => [d.kind, d.issue])).toContainEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
    ])
    expect(fake.calls.filter(readsNamedPulls)).toEqual([])
  })
})

Deno.test(`an item that finishes a merge is still dropped when closed or no longer a candidate`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    const fake = github(P1(1), P1(2))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    const claimed = issue(2, [`p1-critical`, `in-progress`])
    fake.views.set(`${SHOP}#2`, fake.view(claimed, SHOP))
    await tick(deps(sql, fake))
    expect((await held(sql)).slice(0, 2)).toEqual([
      [DecisionKind.Dropped, `${SHOP}#1`, `closed`],
      [DecisionKind.Dropped, `${SHOP}#2`, `no longer a candidate`],
    ])
  })
})

Deno.test(`a new plan keeps an unlisted merge_after item queued and drops a merge_stopped one`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    const fake = github(P1(1), P1(2), P1(3))
    fake.issues.set(SHOP, [P1(1), P1(2)])
    await tick(deps(sql, fake))
    fake.issues.set(SHOP, [P1(3)])
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.filter((d) => d.issue === `${SHOP}#1`).map((d) => d.kind))
      .toEqual([DecisionKind.WouldStart])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
      [`${SHOP}#2`, QueueStatus.Dropped, `no longer a candidate`],
      [`${SHOP}#3`, QueueStatus.Queued, null],
    ])
  })
})

/** What a run left on `ref`'s row. */
async function leftOf(sql: postgres.Sql, ref: string) {
  const [row] = await sql`SELECT status, reason, handoff, merges FROM queue_items
    WHERE issue = ${ref}`
  return row
}

Deno.test(`a new plan keeps a parked item with stored merges queued, with its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    const merges = [{ pr: `${SHOP}#8`, head: `a`.repeat(40) }]
    await leftRow(sql, `${SHOP}#9`, { handoff: `H`, merges })
    await tick(deps(sql, github(P1(1))))
    expect((await leftOf(sql, `${SHOP}#1`)).status).toBe(QueueStatus.Queued)
    expect(await leftOf(sql, `${SHOP}#9`)).toEqual({
      status: QueueStatus.Queued,
      reason: null,
      handoff: `H`,
      merges,
    })
  })
})

/** Asserts `ref`'s row holds no handoff and its next brief has no handoff section. */
async function handoffIsGone(sql: postgres.Sql, ref: string) {
  expect((await leftOf(sql, ref)).handoff).toBe(null)
  expect(leadBriefText(`B`, (await readBriefItem(sql, ref))!, NO_WHY, NO_FACTS)).not.toContain(
    `handoff`,
  )
}

Deno.test(`an item a new plan no longer lists loses its handoff, a listed one keeps it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `${SHOP}#1`, { handoff: `H` })
    await leftRow(sql, `${SHOP}#9`, { handoff: `H` })
    await tick(deps(sql, github(P1(1))))
    expect(await leftOf(sql, `${SHOP}#9`)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
    })
    await handoffIsGone(sql, `${SHOP}#9`)
    expect(await leftOf(sql, `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Queued,
      handoff: `H`,
    })
  })
})

Deno.test(`an item the pass finds closed loses its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `${SHOP}#1`, { handoff: `H` })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake))
    expect(await leftOf(sql, `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `closed`,
    })
    await handoffIsGone(sql, `${SHOP}#1`)
  })
})

/** A tick where open `acme/shop#1` is blocked by `acme/seed#4`, which may be queued. */
async function tickBlockedBySeed(sql: postgres.Sql) {
  const fake = github(P1(1))
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
  ])
  fake.views.set(`acme/seed#4`, fake.view(issue(4, [`p4-low`]), `acme/seed`))
  return await tick(deps(sql, fake))
}

Deno.test(`a dropped blocker queued again starts without its old handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('seed', ${SEED})`
    await leftRow(sql, `acme/seed#4`, { status: QueueStatus.Dropped, handoff: `H` })
    await tickBlockedBySeed(sql)
    expect((await leftOf(sql, `acme/seed#4`)).status).toBe(QueueStatus.Queued)
    await handoffIsGone(sql, `acme/seed#4`)
  })
})

Deno.test(`a blocker the plan drops and the same pass queues again loses its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('seed', ${SEED})`
    await leftRow(sql, `acme/seed#4`, { handoff: `H` })
    const result = await tickBlockedBySeed(sql)
    expect(result?.lines).toContain(`queued acme/seed#4 first: acme/shop#1 waits on it`)
    expect((await leftOf(sql, `acme/seed#4`)).status).toBe(QueueStatus.Queued)
    await handoffIsGone(sql, `acme/seed#4`)
  })
})

/** One tick with old item 1 `waiting` with merges on `acme/seed#4`, whose state is `seed4`. */
async function waitingMerge(sql: postgres.Sql, seed4: `OPEN` | `CLOSED`, load?: LoadSignals) {
  await ready(sql)
  await oldItem(sql, `${SHOP}#1`, {
    status: `waiting`,
    waitsOn: [`acme/seed#4`],
    merges: { pr: 12 },
  })
  const fake = github(P1(1), P1(2))
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: seed4 })
  await tick(deps(sql, fake, load))
  return await held(sql)
}

Deno.test(`a waiting item with merges that would be queued again is skipped as merging`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingMerge(sql, `CLOSED`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
  })
})

Deno.test(`a waiting item with merges that would be queued again is merging in a held pass too`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingMerge(sql, `CLOSED`, BUSY)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, WHY],
    ])
  })
})

Deno.test(`a waiting item with merges that would not be queued again is not merging`, async () => {
  await withSchema(async (sql) => {
    expect((await waitingMerge(sql, `OPEN`))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
    )
  })
  await withSchema(async (sql) => {
    expect((await waitingMerge(sql, `OPEN`, BUSY))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
    )
  })
})

Deno.test(`the inputs carry handoff texts, merge flags and waiting merges of queued and waiting rows`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: acme/seed#7`, mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, {
      status: `waiting`,
      merges: { pr: 2 },
      mergeStopped: true,
    })
    await oldItem(sql, `${SHOP}#3`, { mergeAfter: true, mergeStopped: true })
    await oldItem(sql, `${SHOP}#4`, {
      status: `claimed`,
      handoff: `Next: stale`,
      merges: { pr: 4 },
      mergeAfter: true,
      mergeStopped: true,
    })
    await oldItem(sql, `${SHOP}#5`, { merges: { pr: 5 } })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.handoffs).toEqual(new Map([[`${SHOP}#1`, `Next: acme/seed#7`]]))
    expect(inputs.mergeAfter).toEqual([`${SHOP}#1`, `${SHOP}#3`])
    expect(inputs.mergeStopped).toEqual([`${SHOP}#2`, `${SHOP}#3`])
    expect(inputs.waitingMerges).toEqual([`${SHOP}#2`])
  })
})

const PR_7 = `https://github.com/acme/shop/pull/7`
const PR_8 = `https://github.com/acme/seed/pull/8`
const prChecks = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[1] === `pr` && argv[2] === `checks`)

Deno.test(`a handoff item whose pull requests still run checks is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await ready(sql, 1)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7, then ${PR_8}.` })
    const fake = github(P1(1), P1(2))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    fake.checks.set(`acme/seed#8`, [`pass`, `pending`])
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}, ${PR_8}`],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
    expect(prChecks(fake).length).toBe(2)
  })
})

Deno.test(`in a held pass an item whose checks still run takes no place under the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.` })
    const fake = github(P1(1), P1(2))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake, BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}`],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Stopped, null, through(1)],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`${SHOP}#2`])
  })
})

Deno.test(`handoffs share a pending check within a tick and read it again next tick`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Wait for ${PR_7}` })
    const fake = github(P1(1), P1(2), P1(3))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    const pass = deps(sql, fake)
    await tick(pass)
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `checks still running on ${PR_7}`],
      [DecisionKind.WouldStart, `${SHOP}#3`, START],
    ])
    expect(prChecks(fake)).toHaveLength(1)
    fake.checks.set(`${SHOP}#7`, [`pass`])
    const next = await tick(pass)
    expect(next?.decisions[0].kind).toBe(DecisionKind.WouldStart)
    expect(prChecks(fake)).toHaveLength(2)
  })
})

Deno.test(`a handoff item starts when gh cannot read its pull request's checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.failing.add(`${SHOP}#7`)
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([[DecisionKind.WouldStart, `${SHOP}#1`, START]])
    expect(prChecks(fake).length).toBe(1)
  })
})

Deno.test(`a blocked handoff item waits without asking about its checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.blockedBy.set(`${SHOP}#1`, [SEED_4])
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake))
    expect(prChecks(fake)).toEqual([])
    expect((await items(sql))[0].status).toBe(QueueStatus.Waiting)
  })
})

Deno.test(`running checks are named before another run on the same item`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await run(sql, { issue: `${SHOP}#1` })
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake))
    expect((await held(sql))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}`],
    )
  })
})

Deno.test(`an item without a handoff never asks about checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    const fake = github(P1(1))
    await tick(deps(sql, fake))
    expect(prChecks(fake)).toEqual([])
  })
})

Deno.test(`between the limits a watch that passed outside the focus is not held for the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { watches: watch() })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN, pipeline(`success`)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`under the load hold watches that passed count as finishing, up to the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    await oldItem(sql, `${SHOP}#2`, { watches: watch() })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY, pipeline(`success`)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, capped(1, 1)],
      [DecisionKind.Stopped, null, through(1)],
    ])
  })
})

Deno.test(`a waiting merge_after row whose watch has not settled is skipped as watching`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
      mergeAfter: true,
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

const TS_LIBS = `spy4x/ts-libs`
const ROOT = `acme/shop#9`
const CHAIN = `unblock:${ROOT}`
const HOLD_RELEASE = DecisionKind.WouldHoldRelease
const CHAIN_HOLD = `held release of ${TS_LIBS}: the other blockers of ${ROOT} are unmerged`
const HALF_HOUR_MS = 30 * 60_000

/** Adds a queued release of ts-libs with no version, on the issue numbered like its id. */
const queuedRelease = (
  sql: postgres.Sql,
  id: number,
  over: Parameters<typeof release>[1] = {},
) => release(sql, { id, issue: `${TS_LIBS}#${id}`, stage: `queued`, version: null, ...over })

const setStage = (sql: postgres.Sql, id: number, stage: string) =>
  sql`UPDATE engine_releases SET stage = ${stage} WHERE id = ${id}`

/** One pass with nothing queued in the focus. */
const releasePass = async (sql: postgres.Sql) => {
  await tick(deps(sql, github()))
}

/** The hold rows of every pass so far, as issue and reason. */
const releaseHolds = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => kind === HOLD_RELEASE).map(([, ref, why]) => [ref, why])

/** The step rows of every pass so far, as issue and reason. */
const releaseStepRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => kind === DecisionKind.WouldReleaseStep)
    .map(([, ref, why]) => [ref, why])

const reached = (id: number, ...stages: string[]) =>
  stages.map((stage) => [`${TS_LIBS}#${id}`, `release of ${TS_LIBS} reached ${stage}`])

const recordedSteps = (sql: postgres.Sql) =>
  sql`SELECT release_id, stage FROM tick_release_steps ORDER BY release_id, stage`

/** Queues issue 1 of the release chain and an unmerged sibling, issue 2, in the old queue. */
async function chainOfTwo(sql: postgres.Sql, sibling = `${TS_LIBS}#2`, status = `queued`) {
  await oldItem(sql, `${TS_LIBS}#1`, { source: CHAIN })
  await oldItem(sql, sibling, { source: CHAIN, status })
}

Deno.test(`a failed unresolved release holds its repository's queued release`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `failed`, version: `1.2.3` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([
      [`${TS_LIBS}#2`, `held release of ${TS_LIBS}: release 1.2.3 failed and is not resolved`],
    ])
  })
})

Deno.test(`a resolved release frees the repository's queued release`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `failed` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    await setStage(sql, 1, `resolved`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toHaveLength(1)
  })
})

Deno.test(`a release in flight holds its repository's queued release on every pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `tag-build`, version: `1.2.3` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    await releasePass(sql)
    const hold = [
      `${TS_LIBS}#2`,
      `held release of ${TS_LIBS}: release 1.2.3 is in flight (tag-build)`,
    ]
    expect(await releaseHolds(sql)).toEqual([hold, hold])
  })
})

Deno.test(`a younger queued release waits behind the oldest of its repository`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([
      [
        `${TS_LIBS}#2`,
        `held release of ${TS_LIBS}: the older queued release for ${TS_LIBS}#1 goes first`,
      ],
    ])
  })
})

Deno.test(`the chain holds the oldest release while a sibling of its repository is unmerged`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`a claimed sibling holds the chain too`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql, `${TS_LIBS}#2`, `claimed`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`the chain hold ends 30 minutes after the release was recorded`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1, { createdAt: new Date(NOW.getTime() - HALF_HOUR_MS) })
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`the chain still holds a release recorded just under 30 minutes ago`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1, { createdAt: new Date(NOW.getTime() - HALF_HOUR_MS + 1) })
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`an unmerged sibling in another repository does not hold the chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql, `acme/seed#2`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`a sibling that has a release, or is done, does not hold the chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql)
    await oldItem(sql, `${TS_LIBS}#3`, { source: CHAIN, status: `done` })
    await release(sql, { id: 2, issue: `${TS_LIBS}#2`, stage: `done` })
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`a release whose queue row has no unblock source has no chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await oldItem(sql, `${TS_LIBS}#1`)
    await oldItem(sql, `${TS_LIBS}#2`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`each stage of a release is recorded once across two passes`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`))
    expect(await recordedSteps(sql)).toEqual([{ release_id: 1, stage: `queued` }])
  })
})

Deno.test(`a stage the mirror skipped is filled in, in order`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await setStage(sql, 1, `tag-build`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(
      reached(1, `queued`, `bump-pr`, `checks`, `tag-build`),
    )
  })
})

Deno.test(`a joined release that ends done records no stage it never walked`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await sql`UPDATE engine_releases SET stage = 'joined', joined_to = 9 WHERE id = 1`
    await releasePass(sql)
    await setStage(sql, 1, `done`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`, `joined`, `done`))
  })
})

Deno.test(`a paused pass records no release row and leaves the steps untouched`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `paused`, `maintenance`)
    await release(sql, { id: 1, stage: `failed` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect((await held(sql)).filter(([kind]) => RELEASE_KINDS.includes(kind as DecisionKind)))
      .toEqual([])
    expect(await recordedSteps(sql)).toEqual([])
  })
})

Deno.test(`a pass that fails records no step, so the next pass still records it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    const failing = github(P1(1))
    failing.failing.add(SHOP)
    expect((await main([], deps(sql, failing))).code).toBe(1)
    expect(await recordedSteps(sql)).toEqual([])
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`))
  })
})

Deno.test(`a release seeded by the migration records no step for its current stage`, async () => {
  await withFreshSchema(async (sql) => {
    await release(sql, { id: 1, stage: `checks`, version: `1.2.3` })
    await applyMigrations(sql, migrationNames().filter((name) => name >= RELEASES_MIGRATION))
    await ready(sql)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual([])
    await setStage(sql, 1, `publish`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `tag-build`, `publish`))
  }, migrationNames().filter((name) => name < RELEASES_MIGRATION))
})

Deno.test(`a release with an unexpected stage or an unreadable recipe fails no pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `pipeline`, recipe: `not a recipe` })
    expect((await main([], deps(sql, github()))).code).toBe(0)
    expect(await releaseStepRows(sql)).toEqual([])
    expect(await releaseHolds(sql)).toEqual([])
  })
})

for (const stage of [`queued`, `joined`, `checks`]) {
  Deno.test(`an issue whose release is ${stage} is skipped and takes no slot`, async () => {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await oldItem(sql, `${SHOP}#1`)
      await release(sql, { issue: `${SHOP}#1`, stage })
      await tick(deps(sql, github(P1(1), P1(2))))
      expect(await queueRows(sql)).toEqual([
        [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
        [DecisionKind.WouldStart, `${SHOP}#2`, START],
      ])
    })
  })
}

Deno.test(`an issue with a release and a merge left is skipped as merging`, async () => {
  await withSchema(async (sql) => {
    await ready(sql, 1)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 11 } })
    await release(sql, { issue: `${SHOP}#1`, stage: `checks` })
    await tick(deps(sql, github(P1(1))))
    expect((await queueRows(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
  })
})

/** One tick with old item 1 `waiting` on `acme/seed#4`, closed, and a release at `stage`. */
async function waitingRelease(sql: postgres.Sql, stage: string) {
  await ready(sql, 1)
  await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
  await release(sql, { issue: `${SHOP}#1`, stage })
  const fake = github(P1(1), P1(2))
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
  await tick(deps(sql, fake))
  return await queueRows(sql)
}

Deno.test(`a waiting issue queued again with an unfinished release takes no slot`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingRelease(sql, `joined`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
  })
})

for (const stage of [`done`, `failed`, `resolved`]) {
  Deno.test(`a ${stage} release no longer makes its queued issue merging`, async () => {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await oldItem(sql, `${SHOP}#1`)
      await release(sql, { issue: `${SHOP}#1`, stage })
      await tick(deps(sql, github(P1(1))))
      expect((await queueRows(sql))[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, START])
    })
  })

  Deno.test(`a ${stage} release no longer makes its waiting issue merging`, async () => {
    await withSchema(async (sql) => {
      expect((await waitingRelease(sql, stage))[0]).toEqual(
        [DecisionKind.WouldStart, `${SHOP}#1`, START],
      )
    })
  })
}

const HOURS = (n: number) => new Date(NOW.getTime() - n * 3600_000)

/** Adds a run of the old engine on shop from `start` to `end` (`null`: running). */
const oldRun = (
  sql: postgres.Sql,
  start: Date,
  end: Date | null,
  over: { id?: string; mode?: number; project?: string | null; cwd?: string } = {},
) =>
  sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, project)
    VALUES (${over.id ?? uuidV7()}, 'lead', ${over.mode ?? 3}, 'opus', 'medium',
      ${over.cwd ?? `/home/u/sync/code`}, NULL, 600, 1000000, 10, '[]', ${start}, ${end},
      ${end === null ? `running` : `done`},
      ${over.project === undefined ? `shop` : over.project})`

/** Adds a run of the new engine from `start` to `end` (`null`: running). */
const ownRun = (
  sql: postgres.Sql,
  start: Date,
  end: Date | null,
  over: { id?: string; mode?: number; issue?: string | null; cwd?: string } = {},
) =>
  sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, issue)
    VALUES (${over.id ?? uuidV7()}, 'lead', ${over.mode ?? 3}, 'opus', 'medium',
      ${over.cwd ?? `/home/u/sync/code`}, 10800, 100000000, 99999, ${start}, ${end},
      ${end === null ? 1 : 2}, ${over.issue === undefined ? `${SHOP}#1` : over.issue})`

/** The standing of `name` in a live pass's ranking, without its name, position and weight. */
async function usageOf(sql: postgres.Sql, name: string) {
  const ranking = (await livePassInputs(sql)).ranking!
  const { runHours, lastStart, running } = ranking.standings.find((s) => s.name === name)!
  return { runHours, lastStart: lastStart === null ? null : new Date(lastStart), running }
}

Deno.test(`the ranking counts both engines' lead and planning hours in the last 24 hours, a running run up to now`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // 4 of its 10 hours fall in the window.
    await oldRun(sql, HOURS(30), HOURS(20))
    // A planning run of the new engine in shop's folder, running for 2 hours.
    await ownRun(sql, HOURS(2), null, { mode: 4, issue: null, cwd: `/home/u/sync/code/shop` })
    // Neither a read nor a write run takes a lead slot.
    await ownRun(sql, HOURS(5), HOURS(1), { mode: 1 })
    await oldRun(sql, HOURS(5), HOURS(1), { mode: 2 })
    expect(await usageOf(sql, `shop`)).toEqual({
      runHours: 6,
      lastStart: HOURS(2),
      running: 1,
    })
  })
})

Deno.test(`the ranking's last start is the newest of both engines, and a run in both counts once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const id = uuidV7()
    await oldRun(sql, HOURS(3), HOURS(2), { id })
    await ownRun(sql, HOURS(3), HOURS(2), { id })
    await ownRun(sql, HOURS(10), HOURS(9))
    // An old run with no project column counts for its working folder's project.
    await oldRun(sql, HOURS(8), HOURS(7), {
      project: null,
      cwd: `/home/u/sync/code/worktrees/shop/feat/x`,
    })
    expect(await usageOf(sql, `shop`)).toEqual({
      runHours: 3,
      lastStart: HOURS(3),
      running: 0,
    })
  })
})

Deno.test(`the ranking's pace is its account's weekly pace, and 0 after the account's weekly reset`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await onAccount(sql, `seed`, `neatsoft`)
    // personal: 36% used 36 hours before its reset, so 64% is left for those hours.
    await saveUsage(sql, `personal`, {
      session: null,
      weekly: { percent: 36, resetsAt: HOURS(-36) },
    }, NOW)
    // neatsoft: its weekly window reset an hour ago, so its reading is stale.
    await saveUsage(sql, `neatsoft`, {
      session: null,
      weekly: { percent: 10, resetsAt: HOURS(1) },
    }, HOURS(30))
    const { standings } = (await livePassInputs(sql)).ranking!
    const paceOf = (name: string) => standings.find((s) => s.name === name)!.pace
    expect(paceOf(`shop`)).toBeCloseTo(64 / 36)
    expect(paceOf(`seed`)).toBe(0)
  })
})

/** The own priority row of `name` with `weight`, focus off. */
const weighted = (sql: postgres.Sql, name: string, position: number, weight: number) =>
  sql`INSERT INTO project_priorities (project, position, weight, focus_until, updated_by)
    VALUES (${name}, ${position}, ${weight}, NULL, 1)`

/**
 * oko first in the order, so the focus has no queued item, then shop and seed, both live with
 * one lead each and planned, under an own ceiling of 1, share mode and no longest wait; shop's
 * issue 1 is first by rank, seed's issue 2 second.
 */
async function rankedPass(sql: postgres.Sql, shopWeight: number, seedWeight: number) {
  await project(sql, OKO, 1, 0)
  await project(sql, SHOP, 1, 1)
  await project(sql, SEED, 1, 2)
  for (const repo of [OKO, SHOP, SEED]) await planned(sql, repo)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW}), ('seed', FALSE, ${NOW})`
  await ownUsage(sql)
  await ownCeiling(sql, 1)
  await sql`INSERT INTO engine_priority_policy (mode, wait_hours, updated_by)
    VALUES ('share', 0, 1)`
  await weighted(sql, `oko`, 0, 1)
  await weighted(sql, `shop`, 1, shopWeight)
  await weighted(sql, `seed`, 2, seedWeight)
  return open(open(github(P1(1)), SEED, P1(2)), OKO)
}

Deno.test(`a live pass with one free slot starts the project with fewer run hours per weight over the rank-first one`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 1, 1)
    await oldRun(sql, HOURS(4), HOURS(1))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SEED}#2`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`a weight-0 project's item starts only when no other project's queued item can`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SEED}#2`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('seed', 'broken CI', 1)`
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, projectStopped(`broken CI`)],
      [DecisionKind.Start, `${SHOP}#1`, START],
    ])
  })
})

Deno.test(`a weight-0 project with Focus today on still starts first, as in the old engine`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    await sql`UPDATE project_priorities SET focus_until = ${new Date(NOW.getTime() + 3600_000)}
      WHERE project = 'shop'`
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`with no live project, a pass keeps the rank order whatever the run hours`, async () => {
  await withSchema(async (sql) => {
    await project(sql, OKO, 1, 0)
    await project(sql, SHOP, 1, 1)
    await project(sql, SEED, 1, 2)
    for (const repo of [OKO, SHOP, SEED]) await planned(sql, repo)
    await meta(sql, `max_leads`, `1`)
    await oldRun(sql, HOURS(4), HOURS(1))
    const fake = open(open(github(P1(1)), SEED, P1(2)), OKO)
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

/** The `stopped` row of a pass the ceiling of 1 ends after one start. */
const CEILING_STOP = [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`]

/** Shop live under a ceiling of 1 with lead limit `leads`, signed in. */
async function liveUnderCeiling(sql: postgres.Sql, leads = 5) {
  await liveShop(sql, leads)
  await ownUsage(sql)
  await ownCeiling(sql, 1)
}

/** Adds shop's issue `n` to the new queue as `queued` at rank `n`, `exclusive` or not. */
const ownQueued = (sql: postgres.Sql, n: number, exclusive = false) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, exclusive,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${`${SHOP}#${n}`}, 'shop', 't', 'p1', ${n}, ${QueueStatus.Queued},
      ${exclusive}, ${NOW}, ${NOW})`

/** A lead run of the old engine running in `project`, which counts under the ceiling. */
const leadIn = (sql: postgres.Sql, project: string) =>
  sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', NULL, 600, 1000000,
      10, '[]', ${NOW}, 'running', ${project})`

Deno.test(`standby: the item a full ceiling stops at is kept as the start it would be, rows unchanged`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(rowsOf(result?.decisions)).toEqual([...STARTS, CEILING_STOP])
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([{
      kind: DecisionKind.Start,
      reason: START,
      project: `shop`,
      issue: `${SHOP}#2`,
      rank: 2,
      waitsOn: [],
    }])
    expect((await items(sql)).map((row) => [row.issue, row.status])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued],
      [`${SHOP}#2`, QueueStatus.Queued],
    ])
  })
})

Deno.test(`standby: a pass the ceiling stops before the walk keeps a queued item and writes only its stop`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(rowsOf(result?.standby)).toEqual(STARTS)
    expect(result?.hold).toBeUndefined()
    expect(await loadHolds(sql)).toEqual([])
    // No queue build: GitHub lists no repository.
    expect(fake.calls.some((call) => call.includes(`list`))).toBe(false)
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
    ])
  })
})

Deno.test(`standby: an item its project's lead limit skips is kept, with the same skipped row`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(rowsOf(result?.decisions)).toEqual([
      ...STARTS,
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    // A live project's skipped row is not stored (`insertDecisions`).
    expect(await held(sql)).toEqual(STARTS)
    expect(rowsOf(result?.standby)).toEqual([[DecisionKind.Start, `${SHOP}#2`, START]])
  })
})

Deno.test(`standby: a shadow project's item at its lead limit is neither read nor kept`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const fake = github(P1(1), P1(2))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    expect(result?.standby).toEqual([])
    expect(fake.calls.filter((argv) => argv.includes(`view`) && argv.includes(`2`))).toEqual([])
  })
})

Deno.test(`standby: an exclusive item is not kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1, true)
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`, `exclusive`]))))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: a paused engine keeps nothing, even at a full ceiling`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownPause(sql)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `paused: owner away`],
    ])
    expect(result?.standby).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`standby: a closed or blocked item after the ceiling is not kept and its queue row stays`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const fake = github(P1(1), P1(2), P1(3))
    fake.views.set(`${SHOP}#2`, { ...fake.view(P1(2), SHOP), state: `CLOSED` })
    fake.views.set(`${SHOP}#3`, { ...fake.view(P1(3), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
      [`${SHOP}#2`, QueueStatus.Queued, null],
      [`${SHOP}#3`, QueueStatus.Queued, null],
    ])
  })
})

Deno.test(`standby: an item another running run works on is not kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#2` })
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: of three items that would start after the ceiling only the first two are kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2), P1(3), P1(4))))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(rowsOf(result?.standby)).toEqual([
      [DecisionKind.Start, `${SHOP}#2`, START],
      [DecisionKind.Start, `${SHOP}#3`, START],
    ])
  })
})

Deno.test(`standby: one project's third item is not kept behind two that would not start`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const fake = github(P1(1), P1(2), P1(3), P1(4))
    for (const n of [2, 3]) {
      fake.views.set(`${SHOP}#${n}`, { ...fake.view(P1(n), SHOP), state: `CLOSED` })
    }
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
  })
})

/** Shop before seed in the order, both live and signed in, each with lead limit `leads`. */
async function liveShopThenSeed(sql: postgres.Sql, leads = 5) {
  await liveShop(sql, leads)
  await project(sql, SEED, leads, 1)
  await planned(sql, SEED)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('seed', FALSE, ${NOW})`
  await ownUsage(sql)
}

/** The same two projects with the only lead slot busy, and `refs` queued in that order. */
async function busyWithQueued(sql: postgres.Sql, ...refs: string[]) {
  await liveShopThenSeed(sql)
  await ownCeiling(sql, 1)
  await leadIn(sql, `other`)
  for (const [at, ref] of refs.entries()) {
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${ref}, ${ref.split(/[/#]/)[1]}, 't', 'p1', ${at + 1},
        ${QueueStatus.Queued}, ${NOW}, ${NOW})`
  }
}

/** Gives each of `refs` an open pull request that closes it, so no run starts for it. */
function cover(fake: FakeGh, ...refs: string[]) {
  for (const ref of refs) {
    fake.closedBy.set(ref, [{
      number: 9,
      state: `OPEN`,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      author: { login: `acme` },
      repository: { nameWithOwner: ref.split(`#`)[0] },
    }])
  }
}

/** The GitHub calls `fake` got about the repository `repo`. */
const callsOn = (fake: FakeGh, repo: string) =>
  fake.calls.filter((argv) => argv.includes(repo) || argv.includes(`name=${repo.split(`/`)[1]}`))

Deno.test(`standby: four held items of the first project leave room for the next one's ready item`, async () => {
  await withSchema(async (sql) => {
    const shop = [1, 2, 3, 4].map((n) => `${SHOP}#${n}`)
    await busyWithQueued(sql, ...shop, `${SEED}#1`)
    const fake = open(github(P1(1), P1(2), P1(3), P1(4)), SEED, P1(1))
    cover(fake, ...shop)
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, `a lead run is active`]])
    expect(rowsOf(result?.standby)).toEqual([[DecisionKind.Start, `${SEED}#1`, START]])
  })
})

Deno.test(`standby: two held items in each of two projects end the tries before a third project`, async () => {
  await withSchema(async (sql) => {
    const covered = [`${SHOP}#1`, `${SHOP}#2`, `${SEED}#1`, `${SEED}#2`]
    await busyWithQueued(sql, ...covered, `${OKO}#1`)
    await project(sql, OKO, 5, 2)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('oko', FALSE, ${NOW})`
    const fake = open(open(github(P1(1), P1(2)), SEED, P1(1), P1(2)), OKO, P1(1))
    cover(fake, ...covered)
    const result = await tick(deps(sql, fake))
    expect(result?.standby).toEqual([])
    expect(callsOn(fake, SEED).length).toBeGreaterThan(0)
    expect(callsOn(fake, OKO)).toEqual([])
  })
})

Deno.test(`standby: a kept item does not count against its project's tries`, async () => {
  await withSchema(async (sql) => {
    await busyWithQueued(sql, ...[1, 2, 3].map((n) => `${SHOP}#${n}`))
    const fake = github(P1(1), P1(2), P1(3))
    cover(fake, `${SHOP}#1`)
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.standby)).toEqual([
      [DecisionKind.Start, `${SHOP}#2`, START],
      [DecisionKind.Start, `${SHOP}#3`, START],
    ])
  })
})

Deno.test(`standby: at their lead limits, one project's held items leave the next one's ready item`, async () => {
  await withSchema(async (sql) => {
    await liveShopThenSeed(sql, 1)
    await ownCeiling(sql, 10)
    await leadIn(sql, `shop`)
    await leadIn(sql, `seed`)
    const fake = open(github(P1(1), P1(2), P1(3), P1(4)), SEED, P1(1))
    cover(fake, ...[1, 2, 3, 4].map((n) => `${SHOP}#${n}`))
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions).filter(([kind]) => kind === DecisionKind.Skipped)).toEqual([
      ...[1, 2, 3, 4].map(
        (n) => [DecisionKind.Skipped, `${SHOP}#${n}`, `shop has 1 of 1 lead runs`],
      ),
      [DecisionKind.Skipped, `${SEED}#1`, `seed has 1 of 1 lead runs`],
    ])
    expect(rowsOf(result?.standby)).toEqual([[DecisionKind.Start, `${SEED}#1`, START]])
  })
})

Deno.test(`standby: a live project whose lead limit is 0 has no item kept, even with a focus`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql, 0)
    // Seed is the focus, so the walk after the ceiling stop runs.
    await project(sql, SEED, 1)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const result = await tick(deps(sql, github(P1(1))))
    expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, `a lead run is active`]])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: a pass the ceiling stops with no focus keeps none and reads nothing`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql, 0)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(result?.room.stop).toBe(`a lead run is active`)
    expect(result?.standby).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`standby: a stopped pass reads nothing for a shadow project's waiting old queue row`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await project(sql, SEED, 1)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${`${SEED}#2`}, 'seed', 't', 'p1', 2, ${QueueStatus.Queued}, ${NOW},
        ${NOW})`
    await oldItem(sql, `${SEED}#2`, { status: `waiting`, waitsOn: [`${SEED}#4`], rank: 2 })
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.standby)).toEqual(STARTS)
    expect(fake.calls.filter((argv) => argv.join(` `).includes(`seed`))).toEqual([])
  })
})

Deno.test(`standby: under a load hold a pass the ceiling stops keeps no new work and records no hold`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const result = await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(result?.standby).toEqual([])
    expect(result?.hold).toBeUndefined()
    expect(await loadHolds(sql)).toEqual([])
  })
})

const BACKLOG = `CI backlog 9 pending over 4`
const FIXING = signals(40, 9)

/** What a pass decided on `refs`, by default items 1 and 2: the plain one and the fix issue. */
const itemRows = async (sql: postgres.Sql, ...refs: string[]) =>
  (await held(sql)).filter(([kind, ref]) =>
    (kind === DecisionKind.Skipped || kind === DecisionKind.WouldStart) &&
    (refs.length ? refs : [`${SHOP}#1`, `${SHOP}#2`]).includes(ref as string)
  )

Deno.test(`a pass held by the CI backlog starts the fix issue of a red main and holds the rest`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#2`)
    await tick(deps(sql, github(P1(1), P1(2)), FIXING))
    expect(await itemRows(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${BACKLOG}`],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
    // The fix is no finishing run: it takes no slot under the cap and the stop counts none.
    expect((await held(sql)).at(-1)).toEqual([DecisionKind.Stopped, null, BACKLOG])
    expect(await loadHolds(sql)).toMatchObject([{ signal: `ci-pending`, let_through: null }])
  })
})

Deno.test(`a red main's fix with a handoff counts as new work and waits past the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#3`, { handoff: `Next: open the PR.` })
    await redMain(sql, SHOP, 7, `${SHOP}#3`)
    await tick(deps(sql, github(P1(1), P1(2), P1(3))))
    expect(await itemRows(sql, `${SHOP}#3`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#3`, `held: at most 2 new start(s) per pass`],
    ])
  })
})

Deno.test(`a red main's fix with a handoff takes no finishing slot in a pass held by the CI backlog`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.` })
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    const result = await tick(deps(sql, github(P1(1), P1(2)), FIXING))
    expect(await itemRows(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
    // The fix's run is not marked finishing, so the next pass's cap does not count it either.
    expect(
      result?.decisions.filter((d) => d.kind === DecisionKind.WouldStart)
        .map((d) => [d.issue, d.finishing ?? false]),
    ).toEqual([
      [`${SHOP}#1`, false],
      [`${SHOP}#2`, true],
    ])
    expect((await held(sql)).at(-1)).toEqual([
      DecisionKind.Stopped,
      null,
      `${BACKLOG}; new work held, 1 finishing run(s) let through`,
    ])
    expect(await loadHolds(sql)).toMatchObject([{ let_through: [`${SHOP}#2`] }])
  })
})

Deno.test(`the CI backlog allows one red fix across repositories, even with a handoff`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await redMain(sql, SEED, 8, `${SEED}#2`)
    await oldItem(sql, `${SEED}#2`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, open(github(P1(1)), SEED, P1(2)), FIXING))
    expect(rowsOf(result?.decisions.filter((d) => !RED_MAIN_KINDS.includes(d.kind)))).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SEED}#2`, `held: ${BACKLOG}`],
      [DecisionKind.Stopped, null, BACKLOG],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`an active red fix holds the CI backlog slot until its run ends`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await redMain(sql, SEED, 8, `${SEED}#2`)
    await ownRun(sql, HOURS(1), null)
    const fake = open(github(), SEED, P1(2))
    fake.views.set(`${SHOP}#1`, fake.view(P1(1), SHOP))
    const next = async () => {
      const result = await tick(deps(sql, fake, FIXING))
      return rowsOf(
        result?.decisions.filter((d) =>
          d.issue === `${SEED}#2` && !RED_MAIN_KINDS.includes(d.kind)
        ),
      )
    }
    expect(await next()).toEqual([[DecisionKind.Skipped, `${SEED}#2`, `held: ${BACKLOG}`]])
    await sql`UPDATE runs SET status = 2, ended_at = ${NOW} WHERE issue = ${`${SHOP}#1`}`
    expect(await next()).toEqual([[DecisionKind.WouldStart, `${SEED}#2`, START]])
  })
})

Deno.test(`a red fix started without a hold takes neither special slot`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1))))
    const starts = result?.decisions.filter((d) => d.kind === DecisionKind.WouldStart)
    expect(starts?.map((d) => [d.issue, !!d.finishing, !!d.redFix])).toEqual([
      [`${SHOP}#1`, false, false],
    ])
  })
})

Deno.test(`a red fix keeps its slot after main turns green until its run ends`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await ownUsage(sql)
    await redMain(sql, SEED, 8, `${SEED}#2`)
    const engine = fakeEngineDeps(sql, { now: () => NOW })
    const item = {
      issue: `${SHOP}#1`,
      title: `Fix main`,
      source: `p1`,
      reason: null,
      handoff: null,
    }
    const input = { ...leadInput(item, `Fix main`, NO_WHY, NO_FACTS), id: uuidV7(), redFix: true }
    const first = await start(engine, input)
    expect(first.body.success).toBe(true)
    const fake = open(github(), SEED, P1(2))
    fake.views.set(`${SHOP}#1`, fake.view(P1(1), SHOP))
    const result = await tick(deps(sql, fake, FIXING))
    expect(rowsOf(result?.decisions)).toContainEqual([
      DecisionKind.Skipped,
      `${SEED}#2`,
      `held: ${BACKLOG}`,
    ])
    const second = { ...input, id: uuidV7(), issue: `${SEED}#2` }
    expect((await start(engine, second)).body).toEqual({
      success: false,
      error: `a red main fix already runs`,
    })
    await sql`UPDATE runs SET status = 2, ended_at = ${NOW} WHERE id = ${input.id}`
    expect((await start(engine, second)).body.success).toBe(true)
  })
})

Deno.test(`a stopped red fix leaves the CI backlog slot for the next live project`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 1, 0)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'paused', 1)`
    await sql.begin((tx) =>
      saveRedStreaks(tx, {
        write: [
          { repo: SHOP, pipeline: 7, issue: `${SHOP}#1` },
          { repo: SEED, pipeline: 8, issue: `${SEED}#2` },
        ],
        remove: [],
      }, [])
    )
    const result = await tick(deps(sql, fake, FIXING))
    expect(result?.decisions.find((d) => d.kind === DecisionKind.Start)?.redFix).toBe(true)
    expect(rowsOf(result?.decisions).filter(([, ref]) => ref)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, projectStopped(`paused`)],
      [DecisionKind.Start, `${SEED}#2`, START],
    ])
  })
})

Deno.test(`a red fix with a handoff cannot use a finishing slot under CPU pressure`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, github(P1(1)), BUSY))
    expect(await itemRows(sql)).toEqual([[DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`]])
  })
})

Deno.test(`a pass held by CPU pressure still holds the fix issue of a red main`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#2`)
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await itemRows(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`a red main with no fix issue lets nothing through a pass held by the CI backlog`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await tick(deps(sql, github(P1(1), P1(2)), FIXING))
    expect(await itemRows(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${BACKLOG}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${BACKLOG}`],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`standby: the walk past a full ceiling writes no skipped row for a stopped project's item`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 1, 0)
    open(open(fake, SHOP, P1(1), P1(2)), SEED, P1(3))
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('seed', 'broken CI', 1)`
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions)).toEqual([[DecisionKind.Start, `${SHOP}#1`, START], [
      DecisionKind.Stopped,
      null,
      `1 of 1 lead runs are active overall`,
    ]])
  })
})

Deno.test(`standby: items a project's exclusive item holds back do not use up the tries`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5, 0)
    await project(sql, SEED, 1, 1)
    for (const repo of [SHOP, SEED]) await planned(sql, repo)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW}), ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    await ownCeiling(sql, 10)
    await leadIn(sql, `seed`)
    for (let n = 1; n <= 5; n++) await ownQueued(sql, n, n === 1)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${`${SEED}#6`}, 'seed', 't', 'p1', 6, ${QueueStatus.Queued}, ${NOW},
        ${NOW})`
    const fake = open(
      github(issue(1, [`p1-critical`, `exclusive`]), P1(2), P1(3), P1(4), P1(5)),
      SEED,
      P1(6),
    )
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, START],
      ...[2, 3, 4, 5].map((
        n,
      ) => [DecisionKind.Skipped, `${SHOP}#${n}`, `shop runs alone: ${SHOP}#1`]),
      [DecisionKind.Skipped, `${SEED}#6`, `seed has 1 of 1 lead runs`],
    ])
    expect(rowsOf(result?.standby)).toEqual([[DecisionKind.Start, `${SEED}#6`, START]])
  })
})

Deno.test(`a renamed row's merges that landed land in the same pass, under the registered name`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await leftRow(sql, `acme/store#9`, { merges: [{ pr: `${SHOP}#20`, head: `a`.repeat(40) }] })
    const fake = github(P1(1))
    fake.renames.set(SHOP, `acme/store`)
    fake.prStates.set(`${SHOP}#20`, { state: `MERGED` })
    fake.restIssues.set(`${SHOP}#9`, { number: 9, state: `closed`, repository_url: `x` })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#9: its PRs merged: ${SHOP}#20`)
    expect(await leftOf(sql, `${SHOP}#9`)).toMatchObject({
      status: QueueStatus.Done,
      merges: null,
    })
  })
})
