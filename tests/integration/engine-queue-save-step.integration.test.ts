import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ghCli, type GitHub } from "@server/engine-queue/github.ts"
import {
  LandingKind,
  landOnItem,
  RELEASE_RECORDED,
  saveLandings,
} from "@server/engine-queue/landed.ts"
import { DecisionKind, QueueStatus, RELEASING } from "@server/engine-queue/queue.ts"
import { readItems } from "@server/engine-queue/store.ts"
import { dryTick, tick, type TickResult } from "@server/engine-queue/tick.ts"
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
  await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED} WHERE issue = ${ref(n)}`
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
          jsrPublished: read(true),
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

Deno.test(`an item whose merged PR's release is done already settles in the same pass`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 1)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await releaseRow(sql, 1)
    close(fake, 1)
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([])
    expect(await statusOf(sql, 1)).toEqual([QueueStatus.Done, `its release ${REPO} 1.5.0 is out`])
  })
})

Deno.test(`of two items merging one PR only the first is releasing, as only it records a release`, async () => {
  await withSchema(async (sql) => {
    const fake = await shop(sql, 2)
    await settledRow(sql, ref(1), { merges: [ENTRY] })
    await settledRow(sql, ref(2), { merges: [ENTRY] })
    const result = await tick(deps(sql, fake))
    expect(decided(result, 1)).toEqual([[DecisionKind.Skipped, ref(1), RELEASING]])
    expect(decided(result, 2).map(([kind]) => kind)).toEqual([DecisionKind.Start])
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
      await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}`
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
