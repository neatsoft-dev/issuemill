import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  DecisionKind,
  dryTick,
  ghCli,
  type GitHub,
  LandingKind,
  landOnItem,
  QueueStatus,
  readItems,
  readRedStreaks,
  RELEASE_RECORDED,
  RELEASING,
  saveLandings,
  saveRedStreaks,
  tick,
  type TickResult,
  withTickLock,
} from "@server/engine-queue/+lib.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { type FakeGh, fakeRepoId } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import {
  decisions,
  deps,
  github,
  items,
  JSR,
  leftRow,
  liveShop,
  meta,
  NOW,
  oldItem,
  ownUsage,
  P1,
  pipeline,
  published,
  rowsOf,
  settledRow,
  SHOP,
  watch,
  withSchema,
} from "./engine-queue-fixture.ts"

const REPO = `spy4x/ts-libs`
const ENTRY = { pr: `${REPO}#7`, head: `a`.repeat(40), release: `minor` }
/** A merge that asks no release. */
const PLAIN = { pr: `${SHOP}#90`, head: `b`.repeat(40) }
const RECIPE = JSON.stringify({
  bump: [`deno`, `task`, `bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/platform`],
})
const ref = (n: number) => `${SHOP}#${n}`

/** Shop live with open issues 1 to `open`, both PRs merged and ts-libs releasable. */
async function shop(sql: postgres.Sql, open = 5): Promise<FakeGh> {
  await liveShop(sql, 10)
  await ownUsage(sql)
  const fake = github(...Array.from({ length: open }, (_, i) => P1(i + 1)))
  for (const pr of [ENTRY.pr, PLAIN.pr]) fake.prStates.set(pr, { state: `MERGED` })
  fake.mainFiles.set(`${REPO}:.ringmaster/release.json`, RECIPE)
  for (let n = 1; n <= open; n++) {
    fake.restIssues.set(ref(n), { number: n, state: `open`, repository_url: `x` })
  }
  return fake
}

function close(fake: FakeGh, n: number) {
  fake.restIssues.set(ref(n), { number: n, state: `closed`, repository_url: `x` })
  fake.views.set(ref(n), { ...fake.view(P1(n), SHOP), state: `CLOSED` })
}

/** Adds the release of `source` on issue `n`, in `stage`. */
const releaseRow = (sql: postgres.Sql, n: number, source = ENTRY.pr, stage = `done`) =>
  sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, version, stage, pr, tag,
      created_at, updated_at)
    VALUES (${uuidV7()}, ${source}, ${REPO}, ${ref(n)}, 'minor', ${sql.json(JSON.parse(RECIPE))},
      '1.5.0', ${stage}, ${`${REPO}#40`}, 'v1.5.0', ${NOW}, ${NOW})`

/** Adds issue `n`'s row that waits for its recorded release, with that release done. */
async function released(sql: postgres.Sql, n: number) {
  await settledRow(sql, ref(n), {})
  await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED},
    releases = ${sql.json([{ source: `${REPO}#6`, after: null }])} WHERE issue = ${ref(n)}`
  await releaseRow(sql, n, `${REPO}#6`)
}

/**
 * One pass with every write of a carry and a landing: issue 1's merge lands and records a release,
 * 2's release is out, 3 carries a blocked hold onto a new row, 4 carries a waiting hold onto a row
 * the queue holds (on a version that is published), and 5's watched pipeline passed.
 */
async function everyLanding(sql: postgres.Sql) {
  const fake = await shop(sql)
  await settledRow(sql, ref(1), { merges: [ENTRY] })
  await released(sql, 2)
  await oldItem(sql, ref(3), { status: `blocked` })
  await leftRow(sql, ref(4))
  await oldItem(sql, ref(4), { status: `waiting`, waitsOn: [JSR] })
  // Neither the hold's time, the queue row's nor the pass's: the save must check the one it read.
  const ago = (ms: number) => new Date(NOW.getTime() - ms)
  await sql`UPDATE engine_queue SET updated_at = ${ago(120_000)} WHERE issue = ${ref(4)}`
  await sql`UPDATE queue_items SET updated_at = ${ago(60_000)} WHERE issue = ${ref(4)}`
  await settledRow(sql, ref(5), { watches: watch() })
  return fake
}

const passed = conditions({
  jsrPublished: () => Promise.resolve(true),
  pipelineStatus: () => Promise.resolve(`success`),
})

const saved = async (sql: postgres.Sql) => ({
  items: await sql`SELECT issue, status, reason, handoff, rank, merges, watches, updated_at
    FROM queue_items ORDER BY issue`,
  releases: await sql`SELECT source, issue, stage FROM queue_releases ORDER BY source`,
  projects: await sql`SELECT project, holds_carried_at FROM queue_projects ORDER BY project`,
})

Deno.test(`a tick writes no carry or landing before its last read of GitHub and the conditions`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const fake = await everyLanding(sql)
    /** Every statement sent and every outside read made, in order. */
    const log: string[] = []
    const logged = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      onnotice: () => {},
      debug: (_, query) => log.push(query.replace(/\s+/g, ` `).trim()),
    })
    const read = <T>(answer: T) => () => {
      log.push(`read`)
      return Promise.resolve(answer)
    }
    let result: TickResult | null
    try {
      result = await tick({
        ...deps(logged, fake, signals(), {
          ...passed,
          jsrMet: read(`jsr:@spy4x/platform@1.2.3`),
          pipelineStatus: read(`success`),
        }),
        github: ghCli((...args) => {
          log.push(`read`)
          return fake.exec(...args)
        }),
      })
    } finally {
      await logged.end({ timeout: 5 })
    }
    const lastRead = log.lastIndexOf(`read`)
    expect(lastRead).toBeGreaterThan(-1)
    for (
      const write of [
        /^INSERT INTO queue_items/,
        /^UPDATE queue_items SET title =/,
        /^UPDATE queue_projects SET holds_carried_at/,
        /^UPDATE queue_items SET merges = NULL/,
        /^INSERT INTO queue_releases/,
        /^UPDATE queue_items SET status =/,
        /^UPDATE queue_items SET watches = NULL/,
      ]
    ) {
      const sent = log.findIndex((entry) => write.test(entry))
      expect([write.source, sent > lastRead]).toEqual([write.source, true])
    }
    expect(result?.lines.filter((line) => line.startsWith(`kept `))).toEqual([])
    expect((await items(sql)).map((row) => [row.issue, row.status])).toEqual([
      [ref(1), QueueStatus.Queued],
      [ref(2), QueueStatus.Queued],
      [ref(3), QueueStatus.Blocked],
      [ref(4), QueueStatus.Queued],
      [ref(5), QueueStatus.Queued],
    ])
    // The carried wait is woken in the pass that carries it.
    expect(rowsOf(result?.decisions)).toContainEqual(
      [DecisionKind.Start, ref(4), `woken: ${JSR} is published`],
    )
  })
})

Deno.test(`a dry pass keeps nothing and gives the lines of the real pass`, async () => {
  await withSchema(async (sql) => {
    const fake = await everyLanding(sql)
    await settledRow(sql, ref(6), {})
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed},
      run_id = ${uuidV7()}, lease_until = ${new Date(NOW.getTime() - 1)} WHERE issue = ${ref(6)}`
    const before = await saved(sql)
    const { lines } = await dryTick(deps(sql, fake, signals(), passed))
    expect(await saved(sql)).toEqual(before)
    for (
      const line of [
        `lease expired: ${ref(6)}`,
        `carried ${ref(3)} from the old queue: carried from the old queue, blocked`,
      ]
    ) expect(lines).toContain(line)
    expect(lines.filter((line) => line.startsWith(`landed: `)).length).toBeGreaterThan(0)
    const real = await tick(deps(sql, fake, signals(), passed))
    expect(lines.toSorted()).toEqual(real?.lines.toSorted())
  })
})

Deno.test(`a second pass carries and lands nothing again`, async () => {
  await withSchema(async (sql) => {
    const fake = await everyLanding(sql)
    await tick(deps(sql, fake, signals(), passed))
    const once = await saved(sql)
    const again = await tick(deps(sql, fake, signals(), passed))
    expect(again?.lines.filter((line) => /^(carried|landed:) /.test(line))).toEqual([])
    expect((await saved(sql)).releases).toEqual(once.releases)
    expect((await saved(sql)).projects).toEqual(once.projects)
  })
})

Deno.test(`a pass that stops on a pause still saves the carry`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql)
    await oldItem(sql, ref(3), { status: `blocked` })
    await meta(sql, `paused`, `owner away`)
    await tick(deps(sql, fake))
    expect(await statusOf(sql, 3)).toEqual([
      QueueStatus.Blocked,
      `carried from the old queue, blocked`,
    ])
    const [project] = await sql`SELECT holds_carried_at FROM queue_projects`
    expect(project.holds_carried_at).toEqual(NOW)
  })
})

/** The kinds and issues of the pass's decisions on `n`. */
const decided = (result: TickResult | null, n: number) =>
  rowsOf(result?.decisions).filter(([, issue]) => issue === ref(n))

const statusOf = async (sql: postgres.Sql, n: number) => {
  const [row] = await sql`SELECT status, reason FROM queue_items WHERE issue = ${ref(n)}`
  return [row.status, row.reason]
}

Deno.test(`a release this pass records keeps the item releasing, though its older ones are done`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await releaseRow(sql, 1, `${REPO}#6`)
    close(fake, 1)
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([[DecisionKind.Skipped, ref(1), RELEASING]])
    expect(await statusOf(sql, 1)).toEqual([QueueStatus.Queued, RELEASE_RECORDED])
  })
})

Deno.test(`an item whose merged PR's release is unfinished in the table stays releasing`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await releaseRow(sql, 1, ENTRY.pr, `queued`)
    close(fake, 1)
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([[DecisionKind.Skipped, ref(1), RELEASING]])
    expect(await statusOf(sql, 1)).toEqual([QueueStatus.Queued, RELEASE_RECORDED])
  })
})

Deno.test(`an item whose merged PR's release is done already is held one pass, then settles`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await releaseRow(sql, 1)
    close(fake, 1)
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([[DecisionKind.Skipped, ref(1), RELEASING]])
    await tick(deps(sql, fake))
    expect(await statusOf(sql, 1)).toEqual([QueueStatus.Done, `its release ${REPO} 1.5.0 is out`])
  })
})

Deno.test(`of two items merging one PR both are releasing, on one release row`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 2)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await settledRow(sql, ref(2), { merges: [ENTRY] })
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([[DecisionKind.Skipped, ref(1), RELEASING]])
    expect(decided(result, 2)).toEqual([[DecisionKind.Skipped, ref(2), RELEASING]])
    expect(await sql`SELECT issue FROM queue_releases`).toEqual([{ issue: ref(1) }])
  })
})

/** `fake` as the tick's `gh`, running `change` once when it reads acme/shop's repository. */
function during(fake: FakeGh, change: () => PromiseLike<unknown>): GitHub {
  let done = false
  return ghCli(async (argv, options) => {
    if (!done && argv[2] === `repos/${SHOP}`) {
      done = true
      await change()
    }
    return await fake.exec(argv, options)
  })
}

const later = new Date(NOW.getTime() + 1000)

for (
  const [kind, seed] of [
    [`merge landing`, (sql: postgres.Sql) => settledRow(sql, ref(1), { merges: [PLAIN] })],
    [
      `merge landing with a release`,
      (sql: postgres.Sql) => settledRow(sql, ref(1), { merges: [ENTRY] }),
    ],
    [`release landing`, (sql: postgres.Sql) => released(sql, 1)],
    [`watch landing`, (sql: postgres.Sql) => settledRow(sql, ref(1), { watches: watch() })],
  ] as const
) {
  Deno.test(`a ${kind} on a row another writer changed is kept, and starts and records nothing`, async () => {
    await withSchema(async (sql) => {
      const fake = await shop(sql, 1)
      await seed(sql)
      const releases = await sql`SELECT source FROM queue_releases`
      const row = async () =>
        (await sql`SELECT status, merges, watches, handoff FROM queue_items`)[0]
      const before = await row()
      const result = await tick({
        ...deps(sql, fake, signals(), pipeline(`success`)),
        github: during(
          fake,
          () => sql`UPDATE queue_items SET reason = 'theirs', updated_at = ${later}`,
        ),
      })
      expect(result?.lines.filter((line) => /^(kept|landed:) /.test(line))).toEqual([
        `kept ${ref(1)} as it changed during the pass`,
      ])
      expect(decided(result, 1).filter(([kind]) => kind === DecisionKind.Start)).toEqual([])
      expect((await decisions(sql)).filter((d) => d.issue === ref(1))).toEqual([])
      expect(await row()).toEqual(before)
      expect((await statusOf(sql, 1))[1]).toEqual(`theirs`)
      expect(await sql`SELECT source FROM queue_releases`).toEqual(releases)
    })
  })
}

for (const [name, kind] of [[`merge`, 1], [`release`, 2], [`watch`, 3]] as const) {
  Deno.test(`a ${name} landing is refused on a row changed after the read`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await settledRow(sql, ref(1), { merges: [PLAIN], watches: watch() })
      const releases = [{ source: `${REPO}#6`, after: `deploy` }]
      await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED},
        releases = ${sql.json(releases)}`
      const refused = await sql.begin(async (tx) => {
        const [item] = await readItems(tx, NOW)
        const write = landOnItem(kind satisfies LandingKind, item, {
          status: QueueStatus.Done,
          reason: `landed`,
          handoff: null,
          rank: 0,
        })
        await sql`UPDATE queue_items SET title = 'theirs', updated_at = ${later}`
        return (await saveLandings(tx, [write], NOW, new Set())).refused.map((r) => r.issue)
      })
      expect(refused).toEqual([ref(1)])
      expect(await statusOf(sql, 1)).toEqual([QueueStatus.Queued, RELEASE_RECORDED])
      const [row] = await sql`SELECT releases FROM queue_items`
      expect(row.releases).toEqual(releases)
    })
  })
}

Deno.test(`a carry another writer got to first is kept, and the next pass carries the project`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 2)
    await oldItem(sql, ref(1), { status: `blocked` })
    await oldItem(sql, ref(2), { status: `blocked` })
    const result = await tick({
      ...deps(sql, fake),
      github: during(
        fake,
        () =>
          sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
            planned_at, updated_at)
          VALUES (${uuidV7()}, ${ref(1)}, 'shop', 't', 'p1', 0, ${QueueStatus.Queued}, 'theirs',
            ${later}, ${later})`,
      ),
    })
    expect(result?.lines.filter((line) => /^(kept|carried) /.test(line))).toEqual([
      `carried ${ref(2)} from the old queue: carried from the old queue, blocked`,
      `kept ${ref(1)} as it changed during the pass`,
    ])
    expect(result?.decisions.filter((d) => d.issue === ref(1))).toEqual([])
    expect(await statusOf(sql, 1)).toEqual([QueueStatus.Queued, `theirs`])
    const carriedAt = async () => (await sql`SELECT holds_carried_at FROM queue_projects`)[0]
    expect(await carriedAt()).toEqual({ holds_carried_at: null })
    await sql`DELETE FROM queue_items WHERE issue = ${ref(1)}`
    await tick(deps(sql, fake))
    expect(await statusOf(sql, 1)).toEqual([
      QueueStatus.Blocked,
      `carried from the old queue, blocked`,
    ])
    expect(await carriedAt()).toEqual({ holds_carried_at: NOW })
  })
})

Deno.test(`a project row changed during the pass leaves the project uncarried without failing it`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    // Stored already, so the pass writes this row only to record the carry.
    await sql`UPDATE queue_projects SET repo_id = ${fakeRepoId(SHOP)}`
    await oldItem(sql, ref(1), { status: `blocked` })
    await tick({
      ...deps(sql, fake),
      github: during(fake, () => sql`UPDATE queue_projects SET updated_at = ${later}`),
    })
    expect((await statusOf(sql, 1))[0]).toEqual(QueueStatus.Blocked)
    expect(await sql`SELECT holds_carried_at FROM queue_projects`).toEqual([
      { holds_carried_at: null },
    ])
  })
})

Deno.test(`an item whose merge lands and whose watch passed gets both in one pass`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [PLAIN], watches: watch() })
    const result = await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect(decided(result, 1).map(([kind]) => kind)).toEqual([DecisionKind.Start])
    const [row] = await sql`SELECT merges, watches, handoff, reason FROM queue_items`
    expect([row.merges, row.watches]).toEqual([null, null])
    expect(row.handoff).toContain(`publish`)
  })
})

Deno.test(`an item whose merge lands it done has its watch not read`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [PLAIN], watches: watch() })
    close(fake, 1)
    let asked = 0
    await tick(deps(
      sql,
      fake,
      signals(),
      conditions({
        pipelineStatus: () => {
          asked++
          return Promise.resolve(`success`)
        },
      }),
    ))
    expect(asked).toEqual(0)
    expect((await statusOf(sql, 1))[0]).toEqual(QueueStatus.Done)
  })
})

Deno.test(`a waiting row dropped as an alias in the pass wakes nothing`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    fake.renames.set(SHOP, `acme/store`)
    await leftRow(sql, ref(1))
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
        planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/store#1', 'shop', 't', 'p1', 1, ${QueueStatus.Waiting},
        ${[JSR]}::text[], ${NOW}, ${NOW})`
    const result = await tick(deps(sql, fake, signals(), published))
    expect(result?.lines).toContain(`deleted acme/store#1: ${ref(1)} holds the issue`)
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, ref(1), `next in the queue: p1`],
    ])
  })
})

/** Ends the session that holds this schema's tick lock, as a dropped connection would. */
async function dropTickLock(sql: postgres.Sql) {
  const dropped = await sql`SELECT pg_terminate_backend(pid, 10000) AS ok FROM pg_locks
    WHERE locktype = 'advisory' AND granted
      AND objid = (hashtext('engine-queue-tick:' || current_schema())::bigint & 4294967295)::oid`
  expect(dropped.map((row) => row.ok)).toEqual([true])
}

const UNLOCK_FAILED = /^could not release the tick's lock: ./

Deno.test(`a pass whose lock connection dies keeps its result and logs the failed unlock`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    const result = await tick({
      ...deps(sql, fake),
      github: during(fake, () => dropTickLock(sql)),
    })
    expect(result?.lines.filter((line) => UNLOCK_FAILED.test(line))).toHaveLength(1)
    expect((await decisions(sql)).map((d) => d.issue)).toContain(ref(1))
  })
})

Deno.test(`a failing pass whose lock connection dies throws its own error`, async () => {
  await withSchema(async (sql) => {
    const lines: string[] = []
    await expect(withTickLock(sql, async () => {
      await dropTickLock(sql)
      throw new Error(`the pass failed`)
    }, (line) => lines.push(line))).rejects.toThrow(`the pass failed`)
    expect(lines).toEqual([expect.stringMatching(UNLOCK_FAILED)])
  })
})

const keptRed = (repo: string) => `kept the red main of ${repo} as it changed during the pass`

const redRecords = (sql: postgres.Sql) =>
  sql`SELECT repo, pipeline, issue FROM tick_red_mains ORDER BY repo`

Deno.test(`a red-main record changed during a pass keeps that change`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await sql`INSERT INTO engine_red_mains (repo, pipeline) VALUES ('acme/seed', 7)`
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES ('acme/seed', 6)`
    const result = await tick({
      ...deps(sql, fake),
      github: during(fake, () => sql`UPDATE tick_red_mains SET pipeline = 9`),
    })
    expect(await redRecords(sql)).toEqual([{ repo: `acme/seed`, pipeline: 9, issue: null }])
    expect(result?.lines).toContain(keptRed(`acme/seed`))
  })
})

Deno.test(`a red-main record and its history are written only over the row the pass read`, async () => {
  await withSchema(async (sql) => {
    const open = async (repo: string, issue: string | null = null) => {
      await sql`INSERT INTO tick_red_mains (repo, pipeline, issue) VALUES (${repo}, 1, ${issue})`
      await sql`INSERT INTO red_main_streaks (repo, pipeline, issue)
        VALUES (${repo}, 1, ${issue})`
    }
    for (const repo of [`a/same`, `a/moved`, `a/gone`, `b/mended`, `b/repiped`, `b/cleared`]) {
      await open(repo)
    }
    await open(`a/refiled`, `x#1`)
    await open(`b/redder`, `x#1`)
    const read = await sql.begin(readRedStreaks) as Awaited<ReturnType<typeof readRedStreaks>>
    // What another process writes between the pass's read and its save.
    await sql`UPDATE tick_red_mains SET pipeline = 5 WHERE repo IN ('a/moved', 'b/repiped')`
    await sql`UPDATE tick_red_mains SET issue = 'x#2' WHERE repo IN ('a/refiled', 'b/redder')`
    await sql`DELETE FROM tick_red_mains WHERE repo IN ('a/gone', 'b/cleared')`
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES ('a/raced', 3)`
    const lines = await sql.begin((tx) =>
      saveRedStreaks(tx, {
        write: [
          { repo: `a/same`, pipeline: 2, issue: `x#1` },
          { repo: `a/moved`, pipeline: 2, issue: null },
          { repo: `a/refiled`, pipeline: 1, issue: `x#3` },
          { repo: `a/gone`, pipeline: 2, issue: null },
          { repo: `a/new`, pipeline: 1, issue: null },
          { repo: `a/raced`, pipeline: 4, issue: null },
        ],
        remove: [`b/mended`, `b/redder`, `b/repiped`, `b/cleared`],
      }, read)
    )
    expect(await redRecords(sql)).toEqual([
      { repo: `a/moved`, pipeline: 5, issue: null },
      { repo: `a/new`, pipeline: 1, issue: null },
      { repo: `a/raced`, pipeline: 3, issue: null },
      { repo: `a/refiled`, pipeline: 1, issue: `x#2` },
      { repo: `a/same`, pipeline: 2, issue: `x#1` },
      { repo: `b/redder`, pipeline: 1, issue: `x#2` },
      { repo: `b/repiped`, pipeline: 5, issue: null },
    ])
    expect(
      await sql`SELECT repo, pipeline, issue, ended_at IS NOT NULL AS ended FROM red_main_streaks
        ORDER BY repo`,
    ).toEqual([
      { repo: `a/gone`, pipeline: 1, issue: null, ended: false },
      { repo: `a/moved`, pipeline: 1, issue: null, ended: false },
      { repo: `a/new`, pipeline: 1, issue: null, ended: false },
      { repo: `a/refiled`, pipeline: 1, issue: `x#1`, ended: false },
      { repo: `a/same`, pipeline: 1, issue: `x#1`, ended: false },
      { repo: `b/cleared`, pipeline: 1, issue: null, ended: false },
      { repo: `b/mended`, pipeline: 1, issue: null, ended: true },
      { repo: `b/redder`, pipeline: 1, issue: `x#1`, ended: false },
      { repo: `b/repiped`, pipeline: 1, issue: null, ended: false },
    ])
    expect(lines).toEqual(
      [`a/moved`, `a/refiled`, `a/gone`, `a/raced`, `b/redder`, `b/repiped`].map(keptRed),
    )
  })
})

/** The `gh` answer for `acme/seed#n`, closed, and its link from shop's issue 1. */
function closedBlocker(fake: FakeGh, n: number) {
  const blocker = `acme/seed#${n}`
  fake.views.set(blocker, { ...fake.view(P1(n), `acme/seed`), state: `CLOSED` })
  return blocker
}

/** Adds shop's row on issue 1, waiting on `blockers`. */
const waitingOn = (sql: postgres.Sql, blockers: string[]) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref(1)}, 'shop', 't', 'p1', 1, ${QueueStatus.Waiting},
      ${blockers}::text[], ${NOW}, ${NOW})`

const linkAt = (sql: postgres.Sql, to: string, open: boolean, title: string, at: Date) =>
  sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
    VALUES (${ref(1)}, ${to}, 'blocked_by', ${open}, ${title}, ${at})
    ON CONFLICT (lower(from_issue), lower(to_issue), kind) DO UPDATE
    SET open = EXCLUDED.open, title = EXCLUDED.title, at = EXCLUDED.at`

const links = (sql: postgres.Sql) =>
  sql`SELECT to_issue, open, title FROM issue_links ORDER BY to_issue`

Deno.test(`a link stamped before a pass and committed during it keeps its state`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    const [recorded, added] = [closedBlocker(fake, 4), closedBlocker(fake, 5)]
    await waitingOn(sql, [recorded, added])
    await linkAt(sql, recorded, true, `Four`, new Date(NOW.getTime() - 60_000))
    const stamped = new Date(NOW.getTime() - 500)
    const result = await tick({
      ...deps(sql, fake),
      github: during(fake, async () => {
        await linkAt(sql, recorded, true, `Four, from the run`, stamped)
        await linkAt(sql, added, true, `Five, from the run`, stamped)
      }),
    })
    expect(await links(sql)).toEqual([
      { to_issue: recorded, open: true, title: `Four, from the run` },
      { to_issue: added, open: true, title: `Five, from the run` },
    ])
    expect(result?.lines.filter((line) => line.startsWith(`kept `))).toEqual([
      `kept the links to ${recorded} as one changed during the pass`,
      `kept the links to ${added} as one changed during the pass`,
      `kept the link ${ref(1)} → ${recorded} as it changed during the pass`,
      `kept the link ${ref(1)} → ${added} as it changed during the pass`,
    ])
  })
})

Deno.test(`a recorded link whose state and title both changed takes both`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    const blocker = closedBlocker(fake, 4)
    await waitingOn(sql, [blocker])
    // Recorded in another letter case, which is still the link the pass read.
    const recorded = `acme/Seed#4`
    await linkAt(sql, recorded, true, `Old title`, new Date(NOW.getTime() - 60_000))
    await tick(deps(sql, fake))
    expect(await links(sql)).toEqual([
      { to_issue: recorded, open: false, title: P1(4).title },
    ])
  })
})
