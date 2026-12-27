import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { QueueStatus } from "@server/engine-queue/+lib.ts"
import { aliasMap, canonOf } from "@server/engine-queue/aliases.ts"
import { readOwnerList, readWorkers, repeatedWaits } from "@server/engine-queue/waits.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { NOW, SHOP, withSchema } from "./engine-queue-fixture.ts"

/** What the waiting rule reads from Postgres (docs/engine-queue.md, "What a waiting issue waits for"). */

const LATER = new Date(NOW.getTime() + 60_000)

/** Stores one ended run of `issue`, `at` minutes after {@link NOW}. */
const ended = (
  sql: postgres.Sql,
  issue: string,
  at: number,
  status: RunStatus,
  result: unknown,
) => {
  const time = new Date(NOW.getTime() + at * 60_000)
  return sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, issue, result)
    VALUES (${uuidV7()}, 'r', 3, 'opus', 'medium', '/r', 60, 1, 1, ${time}, ${time}, ${status},
      ${issue}, ${sql.json(result as never)})`
}

Deno.test(`waiting_since is when the wait began, whatever a writer passes for it`, async () => {
  await withSchema(async (sql) => {
    const since = async () =>
      (await sql<{ since: Date | null }[]>`SELECT waiting_since AS since FROM queue_items`)[0].since
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${`${SHOP}#1`}, 'shop', 't', 'p1', 1, ${QueueStatus.Waiting},
        ${[`${SHOP}#9`]}::text[], ${NOW}, ${NOW})`
    expect(await since()).toEqual(NOW)

    await sql`UPDATE queue_items SET rank = 2, updated_at = ${LATER}, waiting_since = ${LATER}`
    expect(await since()).toEqual(NOW)

    await sql`UPDATE queue_items SET waits_on = ${[`${SHOP}#8`]}::text[], updated_at = ${LATER}`
    expect(await since()).toEqual(LATER)

    await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}`
    expect(await since()).toBeNull()
  })
})

Deno.test(`the owner's list is what GitHub waits on them for and the asks still open`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
      VALUES ('shop', 'manual', 't', ${`https://github.com/Acme/Shop/issues/1`}, 'r', 'o', ${NOW}),
        ('shop', 'gate-failed', 't', ${`https://github.com/acme/shop/pull/2`}, 'r', 'o', ${NOW})`
    const ask = (issue: string | null, over: { answered?: Date; closed?: Date } = {}) =>
      sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at, answered_at,
          closed_at)
        VALUES (${uuidV7()}, 'shop', ${issue}, ${`s${issue}`}, 'decision', 'q', ${NOW},
          ${over.answered ?? null}, ${over.closed ?? null})`
    await ask(`${SHOP}#3`)
    await ask(null)
    await ask(`${SHOP}#4`, { answered: NOW })
    await ask(`${SHOP}#5`, { closed: NOW })
    expect([...await readOwnerList(sql)].sort()).toEqual([1, 2, 3].map((n) => `${SHOP}#${n}`))
  })
})

Deno.test(`an open pull request belongs to the issues whose runs named it`, async () => {
  await withSchema(async (sql) => {
    const prs = [`https://github.com/Acme/Shop/pull/20`]
    await ended(sql, `${SHOP}#1`, 0, RunStatus.Done, { prs })
    await ended(sql, `${SHOP}#1`, 1, RunStatus.Done, { prs })
    await ended(sql, `${SHOP}#2`, 2, RunStatus.Done, { prs: `none` })
    await ended(sql, `${SHOP}#3`, 3, RunStatus.Done, { prs: [] })
    const state = { open: true, title: `t`, updatedAt: NOW.toISOString() }
    const states = new Map([[`${SHOP}#20`, state], [`${SHOP}#21`, { ...state, open: false }]])
    expect(await readWorkers(sql, states)).toEqual(new Map([[`${SHOP}#20`, [`${SHOP}#1`]]]))
    expect(await readWorkers(sql, null)).toEqual(new Map())
  })
})

Deno.test(`an issue is stuck when its newest two runs ended waiting on the same refs`, async () => {
  await withSchema(async (sql) => {
    const waits = (issue: string, at: number, ...refs: string[]) =>
      ended(sql, issue, at, RunStatus.Waiting, { waits_on: refs })
    const [same, moved, once, ran] = [1, 2, 3, 4].map((n) => `${SHOP}#${n}`)
    await waits(same, 0, `${SHOP}#7`)
    await waits(same, 1, `${SHOP}#8`, `${SHOP}#9`)
    await waits(same, 2, `${SHOP}#9`, `${SHOP}#8`)
    await waits(moved, 0, `${SHOP}#8`)
    await waits(moved, 1, `${SHOP}#9`)
    await waits(once, 0, `${SHOP}#9`)
    await waits(ran, 0, `${SHOP}#9`)
    await waits(ran, 1, `${SHOP}#9`)
    await ended(sql, ran, 2, RunStatus.Done, {})
    expect(await repeatedWaits(sql, [same, moved, once, ran])).toEqual(
      new Map([[same, {
        key: `${SHOP}#8, ${SHOP}#9`,
        since: new Date(NOW.getTime() + 60_000),
      }]]),
    )
  })
})

Deno.test(`runs and pull requests stored under another name of the repository count too`, async () => {
  await withSchema(async (sql) => {
    const canon = canonOf(aliasMap([{ repo: SHOP, id: 7, name: `acme/store` }]), [SHOP])
    await ended(sql, `acme/store#1`, 0, RunStatus.Waiting, { waits_on: [`acme/store#8`] })
    // One that names the blocker under both names names it once.
    await ended(sql, `${SHOP}#1`, 1, RunStatus.Waiting, {
      waits_on: [`${SHOP}#8`, `acme/store#8`],
    })
    // Another repository's issue of the same number.
    await ended(sql, `acme/other#1`, 2, RunStatus.Done, {})
    expect(await repeatedWaits(sql, [`${SHOP}#1`], canon)).toEqual(
      new Map([[`${SHOP}#1`, { key: `${SHOP}#8`, since: NOW }]]),
    )
    await ended(sql, `${SHOP}#2`, 3, RunStatus.Done, {
      prs: [`https://github.com/acme/store/pull/20`],
    })
    await ended(sql, `${SHOP}#3`, 4, RunStatus.Done, {
      prs: [`https://github.com/acme/other/pull/20`],
    })
    const state = { open: true, title: `t`, updatedAt: NOW.toISOString() }
    expect(await readWorkers(sql, new Map([[`${SHOP}#20`, state]]), canon)).toEqual(
      new Map([[`${SHOP}#20`, [`${SHOP}#2`]]]),
    )
  })
})
