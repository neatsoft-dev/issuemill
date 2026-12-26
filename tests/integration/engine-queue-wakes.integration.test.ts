import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  type ConditionReads,
  DecisionKind,
  HOLD_UNTIL_UNPAUSED,
  hostConditions,
  leadBriefText,
  type LoadSignals,
  MAX_WATCH_MS,
  MERGING,
  NO_WHY,
  oldQueueHolds,
  projectHeld,
  projectStopped,
  QueueStatus,
  readBriefItem,
  readInputs,
  START_CAP,
  tick,
  waitsInQueue,
  WATCHING,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import {
  BETWEEN,
  BUSY,
  capped,
  decisions,
  deps,
  focusAndSeed,
  focusUntil,
  FOR_FOCUS,
  github,
  held,
  items,
  JSR,
  liveShop,
  loadHolds,
  LOWER,
  meta,
  NOW,
  OKO,
  oldItem,
  open,
  ownCeiling,
  ownUsage,
  P1,
  parked,
  pipeline,
  planned,
  project,
  published,
  queueRows,
  ready,
  release,
  rowsOf,
  run,
  SEED,
  settledRow,
  SHOP,
  signedIn,
  START,
  watch,
  WATCHED,
  WHY,
  withMilestone,
  withSchema,
} from "./engine-queue-fixture.ts"

const OWNER_STOP = `is blocked in Woodpecker, which only the owner can move on`
/** Condition reads that count their calls, answering as `reads` does. */
function counting(reads: ConditionReads = conditions()) {
  const calls: string[] = []
  const counted: ConditionReads = {
    jsrPublished: reads.jsrPublished,
    jsrMet: (ref) => {
      calls.push(ref)
      return reads.jsrMet(ref)
    },
    pipelineStatus: (url) => {
      calls.push(url)
      return reads.pipelineStatus(url)
    },
    pipelinesMet: (entry) => {
      calls.push(entry)
      return reads.pipelinesMet(entry)
    },
  }
  return { calls, counted }
}

/** One tick over issue 1, queued in the old engine with `over`, and issue 2, a plain item. */
async function wakeTick(
  sql: postgres.Sql,
  over: Parameters<typeof oldItem>[2],
  reads: ConditionReads,
  load: LoadSignals = signals(),
) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await oldItem(sql, `${SHOP}#1`, over)
  const result = await tick(deps(sql, github(P1(1), P1(2)), load, reads))
  return { result, rows: await queueRows(sql) }
}

const waitingOnJsr = { status: `waiting`, waitsOn: [JSR] }
const stillWaiting = [
  [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
  [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
]

Deno.test(`a waiting item whose JSR version is published would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

Deno.test(`a waiting item whose JSR version is yanked or unpublished keeps waiting`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, conditions())
    expect(rows).toEqual(stillWaiting)
  })
})

/** An old row waiting only for the start date `date`; {@link NOW} is 2026-11-12 in UTC. */
const waitingUntil = (date: string) => ({ status: `waiting`, waitsOn: [`not before ${date}`] })

Deno.test(`a waiting item whose start date is today would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-12`), conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-12 arrived`,
    ])
  })
})

Deno.test(`a waiting item whose start date passed would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-11`), conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-11 arrived`,
    ])
  })
})

Deno.test(`a waiting item whose start date is tomorrow keeps waiting`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-13`), conditions())
    expect(rows).toEqual(stillWaiting)
  })
})

const PIPELINES_HOLD = `pipelines spy4x/seed pull_request_metadata 20 after 2231`
const PIPELINES_LINE = `Needs pipelines: 20 green pull_request_metadata in spy4x/seed after 2231`
const greens = (met: boolean | null) => conditions({ pipelinesMet: () => Promise.resolve(met) })

/**
 * One tick over issue 1, whose body is `body`, and issue 2, a plain item, both queued in the new
 * queue; `old` adds issue 1 to the old engine's queue too.
 */
async function pipelinesTick(
  sql: postgres.Sql,
  body: string,
  reads: ConditionReads,
  old?: Parameters<typeof oldItem>[2],
) {
  await project(sql, SHOP, 1)
  await planned(sql)
  if (old) await oldItem(sql, `${SHOP}#1`, old)
  const fake = github(P1(1), P1(2))
  fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body })
  await tick(deps(sql, fake, signals(), reads))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])
}

Deno.test(`a queued item with an unmet "Needs pipelines" line waits on it, named in the reason`, async () => {
  await withSchema(async (sql) => {
    expect(await pipelinesTick(sql, `Plan.\n\n${PIPELINES_LINE}\n`, greens(false))).toEqual([
      [DecisionKind.Waiting, `${SHOP}#1`, PIPELINES_HOLD, [PIPELINES_HOLD]],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`, []],
    ])
    const [row] =
      await sql`SELECT status, reason, waits_on FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({
      status: QueueStatus.Waiting,
      reason: PIPELINES_HOLD,
      waits_on: [PIPELINES_HOLD],
    })
  })
})

Deno.test(`a queued item with a future "Not before" line waits on its date, named in the reason`, async () => {
  await withSchema(async (sql) => {
    const hold = `not before 2026-11-13`
    const body = `Plan.\n\nNot before: 2026-11-13\n\n${PIPELINES_LINE}`
    expect(await pipelinesTick(sql, body, greens(false))).toEqual([
      [DecisionKind.Waiting, `${SHOP}#1`, hold, [hold]],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`, []],
    ])
    const [row] =
      await sql`SELECT status, reason, waits_on FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ status: QueueStatus.Waiting, reason: hold, waits_on: [hold] })
  })
})

Deno.test(`an item held by its "Not before" line is queued on that date in UTC`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, `Not before: 2026-11-13`, conditions()))[0][0])
      .toBe(DecisionKind.Waiting)
    const fake = github(P1(1), P1(2))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(P1(1), SHOP),
      body: `Not before: 2026-11-13`,
    })
    await tick({ ...deps(sql, fake), now: () => new Date(`2026-11-13T00:00:00.000Z`) })
    const [row] = await sql`SELECT status FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row.status).not.toBe(QueueStatus.Waiting)
    const last = (await decisions(sql)).filter((d) => d.issue === `${SHOP}#1`).at(-1)
    expect([last?.kind, last?.waits_on]).toEqual([DecisionKind.WouldStart, []])
  })
})

Deno.test(`a queued item whose "Not before" date is today is not held by it`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, `Not before: 2026-11-12`, conditions()))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
  })
})

Deno.test(`a queued item names every unmet "Needs pipelines" line, and not the met one`, async () => {
  await withSchema(async (sql) => {
    const other = `pipelines spy4x/seed push 1 after 9`
    const met = `pipelines spy4x/seed cron 2 after 9`
    const body = `${PIPELINES_LINE}\nNeeds pipelines: 2 green cron in spy4x/seed after 9\n` +
      `Needs pipelines: 1 green push in spy4x/seed after 9`
    const reads = conditions({ pipelinesMet: (entry) => Promise.resolve(entry === met) })
    expect((await pipelinesTick(sql, body, reads))[0]).toEqual([
      DecisionKind.Waiting,
      `${SHOP}#1`,
      `${PIPELINES_HOLD}, ${other}`,
      [PIPELINES_HOLD, other],
    ])
  })
})

Deno.test(`a queued item whose "Needs pipelines" line is met would start`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, PIPELINES_LINE, greens(true)))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
  })
})

Deno.test(`a queued item whose "Needs pipelines" line Woodpecker cannot read is skipped`, async () => {
  const down = conditions({ pipelinesMet: () => Promise.reject(new Error(`down`)) })
  for (const reads of [greens(null), down]) {
    await withSchema(async (sql) => {
      expect((await pipelinesTick(sql, PIPELINES_LINE, reads))[0]).toEqual([
        DecisionKind.Skipped,
        `${SHOP}#1`,
        `Woodpecker could not read ${PIPELINES_HOLD}`,
        [],
      ])
    })
  }
})

Deno.test(`a queued item over 5 "Needs pipelines" lines is skipped without asking Woodpecker`, async () => {
  await withSchema(async (sql) => {
    const body = Array.from(
      { length: 6 },
      (_, i) => `Needs pipelines: ${i + 1} green push in spy4x/seed after 9`,
    ).join(`\n`)
    const { calls, counted } = counting(greens(false))
    expect((await pipelinesTick(sql, body, counted))[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `it names 6 pipelines holds, over 5`,
      [],
    ])
    expect(calls).toEqual([])
  })
})

Deno.test(`an item that finishes a merge is not held by an unmet "Needs pipelines" line`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting(greens(false))
    expect((await pipelinesTick(sql, PIPELINES_LINE, counted, { mergeAfter: true }))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
    expect(calls).toEqual([])
  })
})

const waitingOnHold = { status: `waiting`, waitsOn: [PIPELINES_HOLD] }

Deno.test(`a waiting item whose pipelines hold is met would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnHold, greens(true))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its pipelines hold is met: ${PIPELINES_HOLD}`,
    ])
  })
})

Deno.test(`a waiting item whose pipelines hold is unmet or unreadable keeps waiting`, async () => {
  for (const reads of [greens(false), greens(null)]) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(sql, waitingOnHold, reads)
      expect(rows).toEqual(stillWaiting)
    })
  }
})

Deno.test(`each distinct pipelines hold is read once per pass`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#3`, waitingOnHold)
    const { calls, counted } = counting(greens(false))
    await wakeTick(sql, waitingOnHold, counted)
    expect(calls).toEqual([PIPELINES_HOLD])
  })
})

Deno.test(`the first met entry of waits_on names the wake, a pipelines hold or a start date`, async () => {
  const date = `not before 2026-11-12`
  for (
    const [waitsOn, why] of [
      [[PIPELINES_HOLD, date], `its pipelines hold is met: ${PIPELINES_HOLD}`],
      [[date, PIPELINES_HOLD], `its start date 2026-11-12 arrived`],
    ] as const
  ) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(
        sql,
        { status: `waiting`, waitsOn: [...waitsOn] },
        greens(true),
      )
      expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${why}`])
    })
  }
})

/** An old row whose start date arrived at {@link NOW} and that also waits on {@link JSR}. */
const dateAndJsr = { status: `waiting`, waitsOn: [`not before 2026-11-12`, JSR] }

Deno.test(`an arrived start date wakes an item whose JSR version is published`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, dateAndJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-12 arrived`,
    ])
  })
})

Deno.test(`an arrived start date keeps waiting on an unpublished or unread JSR version`, async () => {
  const unread = conditions({ jsrPublished: () => Promise.reject(new Error(`down`)) })
  for (const reads of [conditions(), unread]) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(sql, dateAndJsr, reads)
      expect(rows).toEqual(stillWaiting)
    })
  }
})

Deno.test(`an arrived start date keeps waiting on a JSR version whose release is unfinished`, async () => {
  await withSchema(async (sql) => {
    await release(sql)
    const { rows } = await wakeTick(sql, dateAndJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a published version whose release is unfinished wakes nothing and says so`, async () => {
  await withSchema(async (sql) => {
    await release(sql)
    const { result, rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
    expect(result?.lines).toContain(
      `${SHOP}#1 keeps waiting: the release of ${JSR} is unfinished`,
    )
  })
})

Deno.test(`a release that joined an unfinished one of the version holds the package back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { id: 1, stage: `done`, recipe: { jsr: [`@spy4x/other`] } })
    await release(sql, { id: 2, version: null, joinedTo: 1 })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a release whose recipe cannot be read holds the package back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { recipe: { jsr: `@spy4x/platform` } })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a finished release, another version's or another package's holds nothing back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { id: 1, stage: `done` })
    await release(sql, { id: 2, stage: `failed` })
    await release(sql, { id: 3, stage: `resolved` })
    await release(sql, { id: 4, version: `9.9.9` })
    await release(sql, { id: 5, recipe: { jsr: [`@spy4x/other`] } })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

/**
 * Adds a release the tick cuts itself (`queue_releases`) at `stage`, of {@link JSR}'s package and
 * version unless `version` is `null`, joined to `joinedTo`; answers its id.
 */
async function cutRelease(
  sql: postgres.Sql,
  stage: string,
  version: string | null = `1.2.3`,
  joinedTo: string | null = null,
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, version, stage,
      joined_to, created_at, updated_at)
    VALUES (${id}, ${`spy4x/ts-libs#${id}`}, 'spy4x/ts-libs', 'acme/ringmaster-next#9', 'patch',
      ${sql.json({ jsr: [`@spy4x/platform`] })}, ${version}, ${stage}, ${joinedTo}, ${NOW},
      ${NOW})`
  return id
}

Deno.test(`a waiting item on a version the tick's own release still publishes keeps waiting, and wakes once it is done`, async () => {
  await withSchema(async (sql) => {
    await cutRelease(sql, `publish`)
    const { result, rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
    expect(result?.lines).toContain(
      `${SHOP}#1 keeps waiting: the release of ${JSR} is unfinished`,
    )
    await sql`UPDATE queue_releases SET stage = 'done'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, github(P1(1), P1(2)), signals(), published))
    expect((await queueRows(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

Deno.test(`a release the tick cuts that joined an unfinished one of the version holds the package back`, async () => {
  await withSchema(async (sql) => {
    const leader = await cutRelease(sql, `done`)
    await sql`UPDATE queue_releases SET recipe = ${sql.json({ jsr: [`@spy4x/other`] })}`
    await cutRelease(sql, `queued`, null, leader)
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

/** This host's condition reads, on a JSR whose `@spy4x/platform` lists `versions`. */
const onJsr = (...versions: string[]) =>
  hostConditions({
    readText: () => Promise.resolve(null),
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({
          versions: Object.fromEntries(versions.map((version) => [version, {}])),
        })),
      ),
    accountsFile: undefined,
  })

/** A version above {@link JSR}'s, and the reason of a wake it meets {@link JSR} with. */
const NEWER = `jsr:@spy4x/platform@1.2.4`
const MET_BY_NEWER = `woken: ${NEWER} is published, newer than the awaited ${JSR}`

Deno.test(`a waiting item on a JSR version that was never published wakes on the newer one, named in the reason`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, onJsr(`1.2.4`))
    expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, MET_BY_NEWER])
  })
})

Deno.test(`a newer version whose own release is unfinished keeps the item waiting until it is done`, async () => {
  await withSchema(async (sql) => {
    await cutRelease(sql, `publish`, `1.2.4`)
    const { result, rows } = await wakeTick(sql, waitingOnJsr, onJsr(`1.2.4`))
    expect(rows).toEqual(stillWaiting)
    expect(result?.lines).toContain(
      `${SHOP}#1 keeps waiting: the release of ${NEWER} is unfinished`,
    )
    await sql`UPDATE queue_releases SET stage = 'done'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, github(P1(1), P1(2)), signals(), onJsr(`1.2.4`)))
    expect((await queueRows(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      MET_BY_NEWER,
    ])
  })
})

Deno.test(`a waiting item whose only newer JSR version is a pre-release keeps waiting`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, onJsr(`1.2.4-rc.1`))
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a JSR wake missing from the shadow queue is made with the old row's rank`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { ...waitingOnJsr, rank: 7 })
    const fake = github()
    fake.views.set(`${SHOP}#1`, fake.view(P1(1), SHOP))
    const result = await tick(deps(sql, fake, signals(), published))
    expect(await items(sql)).toMatchObject([{ issue: `${SHOP}#1`, rank: 7, source: `p1` }])
    expect(result?.lines).toContain(`queued ${SHOP}#1 again: ${JSR} is published`)
  })
})

Deno.test(`a watch that passed goes first and outside its project's limit, as a merge follow-up`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows, result } = await wakeTick(sql, { watches: watch(), rank: 5 }, pipeline(`success`))
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 2 of 1 lead runs`],
    ])
    expect((await decisions(sql))[0].rank).toBe(0)
    expect(result?.decisions.map((d) => d.cause)).toEqual([`merge`, undefined])
  })
})

Deno.test(`a watch that passed still waits under a full ceiling`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    await meta(sql, `max_leads`, `2`)
    await oldItem(sql, `${SHOP}#2`, { watches: watch() })
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`))
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Stopped, null, `2 of 2 lead runs are active overall`],
    ])
  })
})

Deno.test(`a watch that failed would start, under its project's limit, as a stopped-merge follow-up`, async () => {
  await withSchema(async (sql) => {
    const { rows, result } = await wakeTick(sql, { watches: watch() }, pipeline(`failure`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ended failure`,
    ])
    expect(result?.decisions.map((d) => [d.issue, d.cause])).toEqual([
      [`${SHOP}#1`, `merge-stopped`],
      [`${SHOP}#2`, undefined],
    ])
  })
})

Deno.test(`a watch that failed takes no slot past its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`failure`))
    expect(rows[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `shop has 1 of 1 lead runs`,
    ])
  })
})

Deno.test(`a blocked pipeline wakes the item for the owner's action`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`blocked`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ${OWNER_STOP}`,
    ])
  })
})

Deno.test(`a watch still running is skipped before the lead slot is asked for`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`running`))
    expect(rows).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, WATCHING],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
      [DecisionKind.Stopped, null, `2 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`a watch running past 3 hours stops and wakes the item`, async () => {
  await withSchema(async (sql) => {
    const pendingSince = new Date(NOW.getTime() - MAX_WATCH_MS - 1).toISOString()
    const { rows } = await wakeTick(sql, { watches: watch({ pendingSince }) }, pipeline(`running`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} is still running or unreadable after 3 hours`,
    ])
  })
})

Deno.test(`a watch running for exactly 3 hours is still watched`, async () => {
  await withSchema(async (sql) => {
    const pendingSince = new Date(NOW.getTime() - MAX_WATCH_MS).toISOString()
    const { rows } = await wakeTick(sql, { watches: watch({ pendingSince }) }, pipeline(`running`))
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a done row with watches left is read by nobody and stays held`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting(pipeline(`success`))
    const { rows } = await wakeTick(sql, { status: `done`, watches: watch() }, counted)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`done`)])
    expect(calls).toEqual([])
  })
})

Deno.test(`a stopped pass makes no condition read`, async () => {
  await withSchema(async (sql) => {
    await meta(sql, `paused`, `owner away`)
    const { calls, counted } = counting(published)
    await oldItem(sql, `${SHOP}#3`, waitingOnJsr)
    const { rows } = await wakeTick(sql, { watches: watch() }, counted)
    expect(rows.map((row) => row[0])).toEqual([DecisionKind.Stopped])
    expect(calls).toEqual([])
  })
})

Deno.test(`each distinct version and pipeline is read once`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting()
    await oldItem(sql, `${SHOP}#3`, waitingOnJsr)
    await oldItem(sql, `${SHOP}#4`, { watches: watch() })
    await oldItem(sql, `${SHOP}#5`, { ...waitingOnJsr, watches: watch() })
    await wakeTick(sql, waitingOnJsr, counted)
    expect(calls.sort()).toEqual([WATCHED, JSR].sort())
  })
})

Deno.test(`a condition read that throws counts as not met and fails nothing`, async () => {
  await withSchema(async (sql) => {
    const over = { status: `waiting`, waitsOn: [JSR, PIPELINES_HOLD], watches: watch() }
    const { rows } = await wakeTick(sql, over, {
      jsrPublished: () => Promise.reject(new Error(`down`)),
      jsrMet: () => Promise.reject(new Error(`down`)),
      pipelineStatus: () => Promise.reject(new Error(`down`)),
      pipelinesMet: () => Promise.reject(new Error(`down`)),
    })
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a watch value that is no list wakes nothing and adds a line`, async () => {
  await withSchema(async (sql) => {
    const { result, rows } = await wakeTick(sql, { watches: { pipeline: WATCHED } }, published)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
    expect(
      result?.lines.some((line) => line.startsWith(`pipeline watch of ${SHOP}#1 failed: `)),
    )
      .toBe(true)
  })
})

Deno.test(`an empty watch list counts as passed`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: [] }, conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: it watches no pipeline any more`,
    ])
  })
})

/** Ticks once with a run's stored watch on issue 1 of the new queue, its pipeline at `status`. */
async function ownWatchTick(sql: postgres.Sql, status: string) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await settledRow(sql, `${SHOP}#1`, {
    handoff: `H`,
    watches: watch({ pendingSince: NOW_ISO }),
  })
  await tick(deps(sql, github(P1(1), P1(2)), signals(), pipeline(status)))
  const [row] = await sql`SELECT watches FROM queue_items WHERE issue = ${`${SHOP}#1`}`
  const brief = leadBriefText(`B`, (await readBriefItem(sql, `${SHOP}#1`))!, NO_WHY, NO_FACTS)
  return { rows: await queueRows(sql), watches: row.watches, brief }
}

const NOW_ISO = NOW.toISOString()

Deno.test(`a run's watch that passed wakes its item and the next brief carries its after steps`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `success`)
    expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`])
    expect(watches).toBeNull()
    expect(brief).toContain(`- Where an earlier run left it: ${WATCHED} passed; now: publish`)
    expect(brief).toContain(
      `H\n\n## Pipeline passed\n\nThe tick saw ${WATCHED} passed; now: publish`,
    )
  })
})

Deno.test(`a run's watch that failed wakes its item with the failure as the reason`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `failure`)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ended failure`,
    ])
    expect(watches).toBeNull()
    expect(brief).toContain(`- Where an earlier run left it: ${WATCHED} ended failure`)
    expect(brief).toContain(`## Pipeline watch stopped\n\n${WATCHED} ended failure.`)
    expect(brief).not.toContain(`publish`)
  })
})

Deno.test(`a run's watch still running keeps its item skipped as watching`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `running`)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
    expect(watches).toEqual(watch({ pendingSince: NOW_ISO }))
    expect(brief).not.toContain(`## Pipeline`)
  })
})

Deno.test(`an item the old tick merges in code stays skipped and its watch is not read`, async () => {
  await withSchema(async (sql) => {
    const over = { merges: { pr: 12 }, watches: watch() }
    const { calls, counted } = counting(pipeline(`success`))
    const { rows } = await wakeTick(sql, over, counted)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
    expect(calls).toEqual([])
  })
})

Deno.test(`a run's watch waits while its row still holds merges: the merge goes first`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const merges = [{ pr: `${SHOP}#8`, head: `a`.repeat(40) }]
    await settledRow(sql, `${SHOP}#1`, { merges, watches: watch({ pendingSince: NOW_ISO }) })
    const { calls, counted } = counting(pipeline(`success`))
    const result = await tick(deps(sql, github(P1(1), P1(2)), signals(), counted))
    const [row] = await sql`SELECT watches, reason FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ watches: watch({ pendingSince: NOW_ISO }), reason: null })
    expect(calls).toEqual([])
    expect(result?.lines.some((line) => line.startsWith(`pipeline watch of ${SHOP}#1`)))
      .toBe(false)
  })
})

Deno.test(`a new plan keeps a queued item whose run's watch has not settled`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await settledRow(sql, `${SHOP}#1`, { watches: watch({ pendingSince: NOW_ISO }) })
    const fake = github(P1(1), P1(2), P1(3))
    fake.issues.set(SHOP, [P1(1), P1(2)])
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    fake.issues.set(SHOP, [P1(3)])
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    const [row] = await sql`SELECT status, watches FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ status: QueueStatus.Queued, watches: watch({ pendingSince: NOW_ISO }) })
    expect((await items(sql)).find((each) => each.issue === `${SHOP}#2`)?.status)
      .toBe(QueueStatus.Dropped)
  })
})

Deno.test(`a waiting item with an unsettled watch stays skipped when its blocker closed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a waiting item whose watch settled would start while its blocker is open`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, fake.view(issue(4), `acme/seed`))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

/**
 * The fake `gh` with issue 1 blocked through a blocked-by link by the open acme/seed#4, which
 * someone else wrote, so the tick does not queue it first.
 */
function blockedByLink(...others: ReturnType<typeof issue>[]): FakeGh {
  const fake = github(P1(1), ...others)
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
  ])
  const outside = { ...issue(4), author: { login: `someone-else` } }
  fake.views.set(`acme/seed#4`, fake.view(outside, `acme/seed`))
  return fake
}

Deno.test(`a pass writes one row for each item already waiting, and none for one it parks itself`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    const fake = blockedByLink(P1(2), P1(3))
    fake.blockedBy.set(`${SHOP}#2`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    // 3 is parked by the walk itself: its "Needs first" is not a blocked-by link the plan reads.
    fake.views.set(`${SHOP}#3`, { ...fake.view(P1(3), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Skipped, `${SHOP}#2`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Waiting, `${SHOP}#3`, `blocked by ${SHOP}#11`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a pass with only waiting items still ends as a pass with no queued item`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await tick(deps(sql, blockedByLink()))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a merge run reads no blockers and no "Needs first"`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body: `Needs first: #9` })
    fake.views.set(`${SHOP}#9`, fake.view(issue(9), SHOP))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

Deno.test(`a merge run on a closed issue is dropped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Dropped, `${SHOP}#1`, `closed`])
  })
})

Deno.test(`a merge run on an issue that is no candidate any more is dropped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    const taken = issue(1, [`p1-critical`, `in-progress`])
    fake.views.set(`${SHOP}#1`, fake.view(taken, SHOP))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.Dropped,
      `${SHOP}#1`,
      `no longer a candidate`,
    ])
  })
})

Deno.test(`a merge run the old engine queued after a pass goes outside its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { mergeAfter: true }, conditions())
    expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, START])
  })
})

Deno.test(`a merge run the old engine queued after a stop stays under its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { mergeStopped: true }, conditions())
    expect(rows[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `shop has 1 of 1 lead runs`,
    ])
  })
})

/** The first decision of a pass over {@link withMilestone}, the old queue holding issue 2 as `over`. */
async function toolingMergeRun(
  sql: postgres.Sql,
  over: Parameters<typeof oldItem>[2],
  reads: ConditionReads,
) {
  await project(sql, SHOP, 5)
  await planned(sql)
  await oldItem(sql, `${SHOP}#2`, over)
  await tick(deps(sql, withMilestone(), signals(), reads))
  return (await held(sql))[0]
}

Deno.test(`a tooling item whose watch passed keeps its place ahead of its milestone`, async () => {
  await withSchema(async (sql) => {
    expect(await toolingMergeRun(sql, { watches: watch() }, pipeline(`success`))).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#2`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

Deno.test(`a tooling item the old engine queued after a stop keeps its place ahead of its milestone`, async () => {
  await withSchema(async (sql) => {
    expect(await toolingMergeRun(sql, { mergeStopped: true }, conditions())).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#2`,
      `next in the queue: p1-tooling`,
    ])
  })
})

Deno.test(`a held pass lets a settled watch through as finishing and holds new work`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`), BUSY)
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`a held pass at its finishing cap skips a settled watch`, async () => {
  await withSchema(async (sql) => {
    await meta(sql, `load_finish_cap`, `0`)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`), BUSY)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, capped(0, 0)])
  })
})

Deno.test(`a held pass holds an item woken by a JSR version, which finishes nothing`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, published, BUSY)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`])
  })
})

Deno.test(`the inputs name queued watches without merges`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    await oldItem(sql, `${SHOP}#2`, { watches: watch(), merges: { pr: 1 } })
    await oldItem(sql, `${SHOP}#3`, { status: `done`, watches: watch() })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.watching).toEqual([`${SHOP}#1`])
  })
})

const SEED_CWD = `/home/u/sync/code/worktrees/seed/feat/x`
/** An open issue of `repo` as GitHub lists it under "blocked by". */
const blocker = (repo: string, number: number) => ({
  number,
  state: `open`,
  repository_url: `https://api.github.com/repos/${repo}`,
})

/** Load signals with these readings that count how often each is read. */
function counted(pressure: number, ciPending: number) {
  const reads = { pressure: 0, ci: 0 }
  const load: LoadSignals = {
    pressure: () => {
      reads.pressure++
      return Promise.resolve(pressure)
    },
    ciPending: () => {
      reads.ci++
      return Promise.resolve(ciPending)
    },
  }
  return { reads, load }
}

Deno.test(`between the limits a focus item starts and another waits, with no load hold row`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(P1(1)), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
    ])
    expect(await loadHolds(sql)).toEqual([])
  })
})

/** A CI backlog over the default lower limit of 2 and under the upper limit of 4. */
const BETWEEN_CI = signals(0, 3)
const CAPPED = `held: at most ${START_CAP} new start(s) per pass`

Deno.test(`between the limits a pass starts at most the cap of new focus items`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(P1(1), P1(2), P1(3)), SEED), BETWEEN_CI))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SHOP}#3`, CAPPED],
    ])
  })
})

Deno.test(`a CI backlog at the upper limit caps new starts without holding work outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `ci_pending_limit`, `70`)
    await meta(sql, `ci_pending_other_limit`, `70`)
    const { load, reads } = counted(0, 70)
    await tick(deps(sql, open(github(P1(1)), SEED, P1(2), P1(3)), load))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${SEED}#3`, CAPPED],
    ])
    expect(await loadHolds(sql)).toEqual([])
    expect(reads.ci).toBe(1)
  })
})

Deno.test(`between the limits a finishing item starts beside the capped new items`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, open(github(P1(1), P1(2), P1(3)), SEED), BETWEEN_CI))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.WouldStart, `${SHOP}#3`, START],
    ])
  })
})

Deno.test(`a pass on a calm host starts at most 2 new items`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(P1(1), P1(2), P1(3)), SEED), signals(0, 0)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SHOP}#3`, CAPPED],
    ])
  })
})

/** One calm tick over shop's issues 1 to 5, of which `handoff` and `merge` only finish work. */
async function finishingTick(sql: postgres.Sql, handoff: number, merge: number) {
  await focusAndSeed(sql)
  await oldItem(sql, `${SHOP}#${handoff}`, { handoff: `Next: open the PR.` })
  await oldItem(sql, `${SHOP}#${merge}`, { mergeStopped: true })
  await tick(deps(sql, open(github(P1(1), P1(2), P1(3), P1(4), P1(5)), SEED), signals(0, 0)))
  return await held(sql)
}

Deno.test(`finishing items ranked before the new ones do not count towards the cap`, async () => {
  await withSchema(async (sql) => {
    expect(await finishingTick(sql, 1, 2)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.WouldStart, `${SHOP}#3`, START],
      [DecisionKind.WouldStart, `${SHOP}#4`, START],
      [DecisionKind.Skipped, `${SHOP}#5`, CAPPED],
    ])
  })
})

Deno.test(`finishing items ranked after the cap is reached still start`, async () => {
  await withSchema(async (sql) => {
    expect(await finishingTick(sql, 4, 5)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SHOP}#3`, CAPPED],
      [DecisionKind.WouldStart, `${SHOP}#4`, START],
      [DecisionKind.WouldStart, `${SHOP}#5`, START],
    ])
  })
})

/** A CI backlog at both limits, which holds nothing, for the focus or altogether. */
async function atCiLimits(sql: postgres.Sql): Promise<LoadSignals> {
  await meta(sql, `ci_pending_limit`, `70`)
  await meta(sql, `ci_pending_other_limit`, `70`)
  // The same limits of the new engine's own, which a live pass reads.
  await sql`INSERT INTO engine_load_limits (pressure, ci, pressure_other, ci_other, finish_cap)
    VALUES (40, 70, 20, 70, 2)`
  return signals(0, 70)
}

// A live pass records no `skipped` row, so these read the tick's own decisions.
Deno.test(`a project at its lead limit keeps that reason past the cap and its item stays on standby`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 2)
    await ownUsage(sql)
    const load = await atCiLimits(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2), P1(3)), load))
    const third = rowsOf(result?.decisions).find(([, ref]) => ref === `${SHOP}#3`)
    expect(third?.[2]).toBe(`shop has 2 of 2 lead runs`)
    expect(result?.standby.map((d) => d.issue)).toEqual([`${SHOP}#3`])
  })
})

Deno.test(`a ceiling the capped starts fill still ends the pass with its own row`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await ownCeiling(sql, 2)
    const load = await atCiLimits(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2), P1(3), P1(4)), load))
    expect(rowsOf(result?.decisions).map(([kind, ref]) => [kind, ref])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`],
      [DecisionKind.Start, `${SHOP}#2`],
      [DecisionKind.Stopped, null],
    ])
  })
})

Deno.test(`an idle-held project keeps that reason past the cap`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `idle_hold:seed`, HOLD_UNTIL_UNPAUSED)
    const load = await atCiLimits(sql)
    await tick(deps(sql, open(github(P1(1), P1(2)), SEED, P1(3)), load))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SEED}#3`, projectHeld(HOLD_UNTIL_UNPAUSED)],
    ])
  })
})

Deno.test(`a stopped project keeps that reason past the cap`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await project(sql, SEED, 5, 1)
    await planned(sql, SEED)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('seed', 'broken CI', 1)`
    const load = await atCiLimits(sql)
    const result = await tick(deps(sql, open(github(P1(1), P1(2)), SEED, P1(3)), load))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, START],
      [DecisionKind.Start, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SEED}#3`, projectStopped(`broken CI`)],
    ])
  })
})

/** The `gh issue view` calls that name issue `number`. */
const views = (fake: FakeGh, number: number) =>
  fake.calls.filter((argv) => argv.includes(`view`) && argv.includes(`${number}`))

Deno.test(`a capped item stays queued, is not read before its start and starts in the next pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    const first = github(P1(1), P1(2), P1(3))
    await tick(deps(sql, first))
    expect(views(first, 1).length).toBeGreaterThan(0)
    expect(views(first, 3)).toEqual([])
    const [row] = await sql`SELECT status FROM queue_items WHERE issue = ${`${SHOP}#3`}`
    expect(row.status).toBe(QueueStatus.Queued)
    // The two that started have closed by the next pass.
    const next = await tick(deps(sql, github(P1(3))))
    expect(rowsOf(next?.decisions)).toContainEqual([DecisionKind.WouldStart, `${SHOP}#3`, START])
  })
})

Deno.test(`an item the start check drops or skips does not count towards the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    const fake = github(P1(1), P1(2), P1(3), P1(4), P1(5))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    fake.views.delete(`${SHOP}#2`)
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Dropped, `${SHOP}#1`, `closed`],
      [DecisionKind.Skipped, `${SHOP}#2`, `gh could not read it`],
      [DecisionKind.WouldStart, `${SHOP}#3`, START],
      [DecisionKind.WouldStart, `${SHOP}#4`, START],
      [DecisionKind.Skipped, `${SHOP}#5`, CAPPED],
    ])
  })
})

Deno.test(`a pass that only held items for the focus ends by counting them`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
      [DecisionKind.Stopped, null, `2 queued item(s) held for the focus: ${LOWER}`],
    ])
  })
})

Deno.test(`an item the old queue holds done keeps that reason between the limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { status: `done` })
    await tick(deps(sql, open(github(), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, oldQueueHolds(`done`)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`between the limits a blocker the focus reaches through a chain starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const fake = open(github(P1(1)), SEED, P1(5), P1(6), P1(7))
    fake.blockedBy.set(`${SHOP}#1`, [blocker(SEED, 5)])
    fake.blockedBy.set(`${SEED}#5`, [blocker(SEED, 6)])
    await tick(deps(sql, fake, BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`${SEED}#5`])],
      [DecisionKind.Skipped, `${SEED}#5`, waitsInQueue([`${SEED}#6`])],
      [DecisionKind.WouldStart, `${SEED}#6`, START],
      [DecisionKind.Skipped, `${SEED}#7`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits an unblock item whose root is in the focus starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    const fake = open(open(github(P1(1)), OKO, issue(3)), SEED, P1(2))
    fake.blockedBy.set(`${SHOP}#1`, [blocker(OKO, 3)])
    await tick(deps(sql, fake, BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`${OKO}#3`])],
      [
        DecisionKind.WouldStart,
        `${OKO}#3`,
        `${SHOP}#1 waits on it; it runs outside its project's lead limit`,
      ],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits a handoff item outside the focus starts, with no finishing cap`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `load_finish_cap`, `0`)
    await oldItem(sql, `${SEED}#2`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits an item outside the focus that finishes a merge starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { mergeAfter: true })
    await oldItem(sql, `${SEED}#3`, { mergeStopped: true })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3), P1(4)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.WouldStart, `${SEED}#3`, START],
      [DecisionKind.Skipped, `${SEED}#4`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits only focus repositories get a planning run`, async () => {
  const cases: [LoadSignals, string[]][] = [
    [BETWEEN, [`shop`]],
    [signals(0, 0), [`shop`, `seed`]],
  ]
  for (const [load, expected] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 5, 0)
      await project(sql, SEED, 5, 1)
      await tick(deps(sql, open(github(P1(1), P1(2)), SEED, P1(3), P1(4)), load))
      const plans = (await decisions(sql)).filter((d) => d.kind === DecisionKind.WouldPlan)
      expect(plans.map((d) => d.project)).toEqual(expected)
    })
  }
})

Deno.test(`the lower limits read as stored, off at 0, and as half the upper when invalid`, async () => {
  const cases: [Record<string, string>, LoadSignals, string | null][] = [
    [{ cpu_pressure_other_percent: `0` }, signals(30, 0), null],
    [{ cpu_pressure_other_percent: `35` }, signals(30, 0), null],
    [{ cpu_pressure_other_percent: `25` }, signals(30, 0), `host CPU pressure 30% over 25%`],
    [{ cpu_pressure_other_percent: `abc` }, signals(30, 0), LOWER],
    [{ cpu_pressure_percent: `36` }, signals(30, 0), `host CPU pressure 30% over 18%`],
    [{ ci_pending_other_limit: `0` }, signals(0, 3), null],
    [{ ci_pending_other_limit: `3` }, signals(0, 3), null],
    [{ ci_pending_other_limit: `1` }, signals(0, 3), `CI backlog 3 pending over 1`],
    [{ ci_pending_other_limit: `abc` }, signals(0, 3), `CI backlog 3 pending over 2`],
    [{ ci_pending_limit: `5` }, signals(0, 4), `CI backlog 4 pending over 3`],
  ]
  for (const [settings, load, why] of cases) {
    await withSchema(async (sql) => {
      await focusAndSeed(sql)
      for (const [key, value] of Object.entries(settings)) await meta(sql, key, value)
      await tick(deps(sql, open(github(), SEED, P1(2)), load))
      expect((await held(sql))[0]).toEqual(
        why
          ? [DecisionKind.Skipped, `${SEED}#2`, `held for the focus: ${why}`]
          : [DecisionKind.WouldStart, `${SEED}#2`, START],
      )
    })
  }
})

Deno.test(`focus today counts a registered project until its date, lead limit or not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1, 0)
    await project(sql, SEED, 0, 1)
    await project(sql, OKO, 1, 2)
    await project(sql, `acme/zond`, 1, 3)
    await project(sql, `acme/mig`, 1, 4)
    await focusUntil(sql, `seed`, `2026-11-20`)
    await focusUntil(sql, `oko`, NOW.toISOString())
    await focusUntil(sql, `zond`, `2026-11-12T04:59:59.999Z`)
    await focusUntil(sql, `mig`, null)
    await focusUntil(sql, `unregistered`, `2026-11-20`)
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.focusToday).toEqual([SEED])
  })
})

Deno.test(`between the limits a project focused today starts and an expired one waits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    await focusUntil(sql, `seed`, `2026-11-12T05:00:00.001Z`)
    await focusUntil(sql, `oko`, `2026-11-12T04:59:59.999Z`)
    await tick(deps(sql, open(open(github(), SEED, P1(2)), OKO, P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${OKO}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`the focus's items go first on a pass with no load`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    await focusUntil(sql, `oko`, `2026-11-20`)
    await tick(deps(sql, open(open(github(P1(1)), SEED, P1(2)), OKO, P1(3))))
    expect((await held(sql)).map((row) => row[1])).toEqual([
      `${SHOP}#1`,
      `${OKO}#3`,
      `${SEED}#2`,
    ])
  })
})

Deno.test(`pressure over its lower limit asks Woodpecker nothing`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `ci_pending_limit`, `0`)
    await meta(sql, `ci_pending_other_limit`, `2`)
    const { reads, load } = counted(30, 9)
    await tick(deps(sql, open(github(), SEED, P1(2)), load))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS])
    expect(reads).toEqual({ pressure: 1, ci: 0 })
  })
})

Deno.test(`a pass reads each signal once for both pairs of limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const { reads, load } = counted(10, 1)
    await tick(deps(sql, open(github(), SEED), load))
    expect(reads).toEqual({ pressure: 1, ci: 1 })
  })
})

Deno.test(`a held pass does not read the lower limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    // Were the lower limits read, this pressure would pass them and Woodpecker would be asked.
    await meta(sql, `cpu_pressure_other_percent`, `60`)
    const { reads, load } = counted(50, 0)
    await tick(deps(sql, open(github(), SEED), load))
    expect(reads).toEqual({ pressure: 1, ci: 0 })
  })
})

Deno.test(`at a cap of 1 the focus's handoff item wins over a parked run outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `load_finish_cap`, `1`)
    const id = await parked(sql, { cwd: SEED_CWD })
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, open(github(P1(1)), SEED), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, null, `continue ${id}: ${capped(1, 1)}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`a focus parked run goes before the queue and one outside the focus after it`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const outside = await parked(sql, {
      cwd: SEED_CWD,
      at: new Date(NOW.getTime() - 60_000),
    })
    const inside = await parked(sql)
    await tick(deps(sql, open(github(P1(1)), SEED)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${inside}`],
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldContinue, null, `continue parked run ${outside}`],
    ])
  })
})

Deno.test(`a ceiling the queue fills ends the pass before the parked runs outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `max_leads`, `1`)
    await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(P1(1), P1(2)), SEED)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`a ceiling a parked run outside the focus meets adds no other ending row`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `max_leads`, `1`)
    await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(P1(1)), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`with no focus repository a full ceiling ends the parked runs without the no-focus row`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES ('oko', 5, ${NOW})`
    await meta(sql, `max_leads`, `1`)
    const cwd = `/home/u/sync/code/oko`
    const first = await parked(sql, { cwd, at: new Date(NOW.getTime() - 60_000) })
    await parked(sql, { cwd })
    await tick(deps(sql, github()))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${first}`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an exclusive item holds every parked run of its project outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const first = await parked(sql, { cwd: SEED_CWD, at: new Date(NOW.getTime() - 60_000) })
    const second = await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(), SEED, issue(2, [`p1-critical`, `exclusive`]))))
    const alone = `seed runs alone: ${SEED}#2`
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, null, `continue ${first}: ${alone}`],
      [DecisionKind.Skipped, null, `continue ${second}: ${alone}`],
    ])
  })
})

/** A live acme/shop that GitHub renamed to acme/store, with issue 1 open. */
function renamedShop(): FakeGh {
  const fake = github(P1(1))
  fake.renames.set(SHOP, `acme/store`)
  return fake
}

Deno.test(`a renamed row's passed watch wakes it and lands in the same pass, under the registered name`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await settledRow(sql, `acme/store#1`, { handoff: `H`, watches: watch() })
    await signedIn(sql, `personal`)
    await tick(deps(sql, renamedShop(), signals(), pipeline(`success`)))
    expect((await queueRows(sql))[0]).toEqual(
      [DecisionKind.Start, `${SHOP}#1`, `woken: ${WATCHED} passed`],
    )
    expect(await sql`SELECT issue, watches, handoff FROM queue_items`).toEqual([{
      issue: `${SHOP}#1`,
      watches: null,
      handoff: `H\n\n## Pipeline passed\n\nThe tick saw ${WATCHED} passed; now: publish`,
    }])
  })
})

Deno.test(`an alias row the pass deletes wakes nothing with its settled watch`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await settledRow(sql, `acme/store#1`, { watches: watch() })
    const { calls, counted } = counting(pipeline(`success`))
    const result = await tick(deps(sql, renamedShop(), signals(), counted))
    expect(calls).toEqual([])
    expect(result?.lines.filter((line) => line.startsWith(`pipeline watch`))).toEqual([])
    expect(await sql`SELECT issue, watches FROM queue_items`).toEqual([
      { issue: `${SHOP}#1`, watches: null },
    ])
  })
})

// https://github.com/spy4x/issuemill/issues/2230
Deno.test(`a waiting item of the old queue starts for the owner's comment, not a stranger's`, async () => {
  for (const author of [`mallory`, `acme`]) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      await planned(sql)
      await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#9`] })
      const at = `2026-11-12T05:01:00Z`
      const fake = github({ ...P1(1), updatedAt: at }, P1(2))
      const comment = { createdAt: at, author: { login: author }, lastEditedAt: null, editor: null }
      fake.changes.set(`${SHOP}#1`, { comments: [comment] })
      await tick(deps(sql, fake))
      const first = (await decisions(sql)).find((d) => d.issue === `${SHOP}#1`)
      expect(first?.kind).toBe(author === `acme` ? DecisionKind.WouldStart : DecisionKind.Skipped)
    })
  }
})
