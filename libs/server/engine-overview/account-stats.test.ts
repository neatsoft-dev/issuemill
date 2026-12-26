import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type AccountMerged, type AccountRun, accountStats } from "./account-stats.ts"

// `shop` runs on account A, `stray` on none.
const ACCOUNTS = new Map([[`shop`, `A`]])

/** A new engine's run of A that started today, at $2. */
const run = (over: Partial<AccountRun> = {}): AccountRun => ({
  account: `A`,
  issue: `acme/shop#1`,
  cwd: `/home/u/sync/code/shop`,
  micros: `2000000`,
  startedToday: true,
  ...over,
})

const ZERO = {
  runsToday: 0,
  runs7: 0,
  mergedToday: 0,
  merged7: 0,
  spendTodayMicros: 0,
  spend7Micros: 0,
}

const statsOf = (runs: AccountRun[], names = [`A`], merged: AccountMerged[] = []) =>
  accountStats(names, runs, ACCOUNTS, merged)

describe(`accountStats`, () => {
  it(`counts a run of today in the today and 7-day numbers, with the merged PRs given`, () => {
    expect(statsOf([run()], [`A`], [{ account: `A`, today: 1, week: 3 }]).get(`A`)).toEqual({
      runsToday: 1,
      runs7: 1,
      mergedToday: 1,
      merged7: 3,
      spendTodayMicros: 2_000_000,
      spend7Micros: 2_000_000,
    })
  })

  it(`counts a run that started 3 days ago in the 7-day numbers only`, () => {
    expect(statsOf([run({ startedToday: false })]).get(`A`)).toEqual({
      ...ZERO,
      runs7: 1,
      spend7Micros: 2_000_000,
    })
  })

  it(`gives merged PRs of an account not listed to no account`, () => {
    const stats = statsOf([], [`A`], [{ account: `B`, today: 1, week: 1 }])
    expect(stats).toEqual(new Map([[`A`, ZERO]]))
  })

  it(`never counts a run of another account in this one's numbers`, () => {
    const stats = statsOf([run({ account: `B` })])
    expect(stats.get(`A`)).toEqual(ZERO)
    expect(stats.has(`B`)).toBe(false)
  })

  it(`counts an old engine's run for its project's account`, () => {
    expect(statsOf([run({ account: null })]).get(`A`)).toMatchObject({ runsToday: 1, runs7: 1 })
  })

  it(`counts an old engine's run of a project with no account for no account`, () => {
    const stray = run({ account: null, issue: `acme/stray#1`, cwd: `/home/u/sync/code/stray` })
    expect(statsOf([stray]).get(`A`)).toEqual(ZERO)
  })

  it(`spends a new run's estimate when it has no cost`, () => {
    // The query gives `COALESCE(cost_micros, estimate_micros)`, so the estimate arrives as micros.
    expect(statsOf([run({ micros: 5 })]).get(`A`)).toMatchObject({
      spendTodayMicros: 5,
      spend7Micros: 5,
    })
  })

  it(`spends nothing for an old run with no cost, and still counts the run`, () => {
    expect(statsOf([run({ account: null, micros: null })]).get(`A`)).toMatchObject({
      runsToday: 1,
      runs7: 1,
      spendTodayMicros: 0,
      spend7Micros: 0,
    })
  })

  it(`gives an account with no runs all zeros`, () => {
    expect(statsOf([], [`A`, `C`])).toEqual(new Map([[`A`, ZERO], [`C`, ZERO]]))
  })
})
