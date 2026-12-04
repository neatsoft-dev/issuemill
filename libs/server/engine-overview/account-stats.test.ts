import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type AccountRun, accountStats } from "./account-stats.ts"

// `shop` runs on account A, `stray` on none.
const ACCOUNTS = new Map([[`shop`, `A`]])

/** A new engine's run of A that started and ended done today, naming PR u1, at $2. */
const run = (over: Partial<AccountRun> = {}): AccountRun => ({
  account: `A`,
  issue: `acme/shop#1`,
  cwd: `/home/u/sync/code/shop`,
  micros: `2000000`,
  startedToday: true,
  started7: true,
  done: true,
  endedToday: true,
  ended7: true,
  prs: [`u1`],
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

const statsOf = (runs: AccountRun[], names = [`A`]) => accountStats(names, runs, ACCOUNTS)

describe(`accountStats`, () => {
  it(`counts a done run of today in every today and 7-day number`, () => {
    expect(statsOf([run()]).get(`A`)).toEqual({
      runsToday: 1,
      runs7: 1,
      mergedToday: 1,
      merged7: 1,
      spendTodayMicros: 2_000_000,
      spend7Micros: 2_000_000,
    })
  })

  it(`counts a run that started 3 days ago and ended yesterday in the 7-day numbers only`, () => {
    const old = run({ startedToday: false, endedToday: false })
    expect(statsOf([old]).get(`A`)).toEqual({
      ...ZERO,
      runs7: 1,
      merged7: 1,
      spend7Micros: 2_000_000,
    })
  })

  it(`counts a run that started 8 days ago and ended done today only in the merged numbers`, () => {
    const late = run({ startedToday: false, started7: false })
    expect(statsOf([late]).get(`A`)).toEqual({ ...ZERO, mergedToday: 1, merged7: 1 })
  })

  it(`counts a run that started and ended 8 days ago nowhere`, () => {
    const gone = run({ startedToday: false, started7: false, endedToday: false, ended7: false })
    expect(statsOf([gone]).get(`A`)).toEqual(ZERO)
  })

  it(`counts a run that did not end done in runs and spend, but not its PRs as merged`, () => {
    const failed = run({ done: false, prs: [`u2`] })
    expect(statsOf([failed]).get(`A`)).toEqual({
      ...ZERO,
      runsToday: 1,
      runs7: 1,
      spendTodayMicros: 2_000_000,
      spend7Micros: 2_000_000,
    })
  })

  it(`counts a PR two done runs name once`, () => {
    expect(statsOf([run(), run()]).get(`A`)).toMatchObject({
      runsToday: 2,
      mergedToday: 1,
      merged7: 1,
    })
  })

  it(`never counts a run of another account in this one's numbers`, () => {
    const stats = statsOf([run({ account: `B` })])
    expect(stats.get(`A`)).toEqual(ZERO)
    expect(stats.has(`B`)).toBe(false)
  })

  it(`counts an old engine's run for its project's account`, () => {
    expect(statsOf([run({ account: null })]).get(`A`)).toMatchObject({ runsToday: 1, merged7: 1 })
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

  it(`reads a malformed PR list as no PRs`, () => {
    expect(statsOf([run({ prs: `u1` })]).get(`A`)).toMatchObject({ mergedToday: 0, merged7: 0 })
  })
})
