import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readAccountUsage } from "@server/engine-overview/accounts.ts"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import { accountInGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * An account's merged PRs on Limits (docs/limits-page.md), on a real Postgres. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const NOW = new Date(`2026-11-28T10:00:00.000Z`)
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 3600_000)

const { withSchema } = migratedSchema({ max: 2 })

/** A run of account `a` that ended parked now, unless `over` says else. */
async function run(
  sql: postgres.Sql,
  result: postgres.JSONValue,
  over: { account?: string; status?: RunStatus; endedAt?: Date } = {},
) {
  const ended = over.endedAt ?? NOW
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, account, result)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10,
      ${ended}, ${ended}, ${over.status ?? RunStatus.Parked},
      ${over.account ?? `a`}, ${sql.json(result)})`
}

/** The stored state of `repo#number`, merged now in a commit of its own unless `over` says else. */
async function stored(
  sql: postgres.Sql,
  repo: string,
  number: number,
  over: { state?: string | null; mergedAt?: Date; commit?: string | null } = {},
) {
  await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, checked_at,
      merge_commit)
    VALUES (${`https://github.com/${repo}/pull/${number}`}, ${repo}, ${number},
      ${over.state === undefined ? `MERGED` : over.state}, ${over.mergedAt ?? NOW}, ${NOW},
      ${over.commit === undefined ? `${repo}#${number}` : over.commit})`
}

/** Each listed account's `[mergedToday, merged7]`. */
async function merged(sql: postgres.Sql) {
  const accounts = await readAccountUsage(sql, [], NOW)
  return Object.fromEntries(
    accounts.filter(({ name }) => [`a`, `b`, `ghost`].includes(name))
      .map(({ name, stats }) => [name, [stats!.mergedToday, stats!.merged7]]),
  )
}

/** A fresh case: account `a` listed, `runs` and stored PRs as `arrange` makes them. */
const counts = (arrange: (sql: postgres.Sql) => Promise<void>) =>
  new Promise<Record<string, number[]>>((resolve, reject) => {
    withSchema(async (sql) => {
      await accountInGroup(sql, `a`)
      await arrange(sql)
      resolve(await merged(sql))
    }).catch(reject)
  })

Deno.test(`a parked run's PR, named only in its merges as owner/repo#n, counts`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { merge: [{ pr: `o/r#1` }] })
      await stored(sql, `o/r`, 1)
    }),
  ).toEqual({ a: [1, 1] })
})

Deno.test(`PR URLs of done and failed runs count`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`https://github.com/o/r/pull/1`] }, { status: RunStatus.Done })
      await run(sql, { prs: [`https://github.com/o/r/pull/2`] }, { status: RunStatus.Failed })
      await stored(sql, `o/r`, 1)
      await stored(sql, `o/r`, 2)
    }),
  ).toEqual({ a: [2, 2] })
})

Deno.test(`an open, closed, unread or never stored PR does not count`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`, `o/r#2`, `o/r#3`, `o/r#4`] })
      await stored(sql, `o/r`, 1, { state: `OPEN` })
      await stored(sql, `o/r`, 2, { state: `CLOSED` })
      await stored(sql, `o/r`, 3, { state: null })
    }),
  ).toEqual({ a: [0, 0] })
})

Deno.test(`a PR counts by when it merged, whenever its run ended`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`] }, { endedAt: daysAgo(9) })
      await run(sql, { prs: [`o/r#2`] })
      await stored(sql, `o/r`, 1, { mergedAt: daysAgo(1) })
      await stored(sql, `o/r`, 2, { mergedAt: daysAgo(8) })
    }),
  ).toEqual({ a: [0, 1] })
})

Deno.test(`a PR named twice, by two runs or by prs and merge, counts once`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`], merge: [{ pr: `o/r#1` }] })
      await run(sql, { prs: [`https://github.com/o/r/pull/1`] })
      await stored(sql, `o/r`, 1)
    }),
  ).toEqual({ a: [1, 1] })
})

Deno.test(`a PR two accounts name counts once for each`, async () => {
  expect(
    await counts(async (sql) => {
      await accountInGroup(sql, `b`)
      await run(sql, { prs: [`o/r#1`] })
      await run(sql, { prs: [`o/r#1`] }, { account: `b` })
      await stored(sql, `o/r`, 1)
    }),
  ).toEqual({ a: [1, 1], b: [1, 1] })
})

Deno.test(`a PR named under the old and the new repository name counts once`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/old#1`] })
      await run(sql, { prs: [`o/new#1`] })
      await stored(sql, `o/old`, 1, { commit: `c1` })
      await stored(sql, `o/new`, 1, { commit: `c1` })
    }),
  ).toEqual({ a: [1, 1] })
})

Deno.test(`two PRs merged in one commit count twice`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`, `o/r#2`] })
      await stored(sql, `o/r`, 1, { commit: `c1` })
      await stored(sql, `o/r`, 2, { commit: `c1` })
    }),
  ).toEqual({ a: [2, 2] })
})

Deno.test(`without a merge commit, the same number in two repositories counts twice`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`, `o/s#1`] })
      await stored(sql, `o/r`, 1, { commit: null })
      await stored(sql, `o/s`, 1, { commit: null })
    }),
  ).toEqual({ a: [2, 2] })
})

Deno.test(`an owner spelled in another letter case is the same PR`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`Own/r#1`, `own/R#1`] })
      await stored(sql, `own/r`, 1, { commit: null })
    }),
  ).toEqual({ a: [1, 1] })
})

Deno.test(`malformed PR lists and entries count nothing and fail nothing`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: `o/r#1`, merge: null })
      await run(sql, { prs: null, merge: `o/r#1` })
      await run(sql, {
        prs: [1, null, {}, [`o/r#1`], `1`, `#1`, `o/r/issues/1`, `o/r#99999999999999999999`],
        merge: [1, null, `o/r#1`, {}, { pr: 1 }, { pr: null }, { pr: [`o/r#1`] }],
      })
      await run(sql, { prs: [`https://github.com/o/r/issues/1`, `x o/r#1`, `o/r#1x`] })
      await run(sql, `o/r#1`)
      await stored(sql, `o/r`, 1)
    }),
  ).toEqual({ a: [0, 0] })
})

// `runs.account` is NOT NULL, so a run of no account cannot exist.
Deno.test(`a run of an unlisted account counts nowhere`, async () => {
  expect(
    await counts(async (sql) => {
      await run(sql, { prs: [`o/r#1`] }, { account: `ghost` })
      await stored(sql, `o/r`, 1)
    }),
  ).toEqual({ a: [0, 0] })
})
