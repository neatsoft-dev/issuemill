/** The Runs page's pure filters: search entries, the search, every menu, the counts and the order. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { RunListRow } from "@domain/engine"
import {
  filterRuns,
  hasFilters,
  kindChoices,
  menuCounts,
  NO_FILTERS,
  periodStart,
  projectChoices,
  runEntry,
  type RunFilters,
  type RunScope,
  searchHits,
  statusChoices,
} from "./runs-filter.ts"

const NOW = Date.parse(`2026-11-12T10:00:00.000Z`)
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(NOW - ms).toISOString()

const run = (id: string, over: Partial<RunListRow> = {}): RunListRow => ({
  id,
  name: `lead`,
  mode: 3,
  issue: null,
  title: null,
  project: `financy`,
  status: `done`,
  startedAt: ago(60_000),
  endedAt: ago(0),
  costMicros: 1_000_000,
  ...over,
})

const ALL: RunScope = { hits: null, since: null }
const filters = (over: Partial<RunFilters>): RunFilters => ({ ...NO_FILTERS, ...over })
const ids = (runs: RunListRow[]) => runs.map((one) => one.id)

describe(`runEntry`, () => {
  it(`finds a run by its issue in every written form, its status words and its kind`, () => {
    const entry = runEntry(
      run(`a`, { issue: `spy4x/financy#104`, status: `timeout`, mode: 4 }),
      `#104 Crypto`,
    )
    expect(entry.label).toBe(`#104 Crypto financy`)
    expect(entry.aliases).toEqual([
      `#104`,
      `104`,
      `financy#104`,
      `spy4x/financy#104`,
      `timeout`,
      `Out of time`,
      `plan`,
      `Planning run`,
      `planning`,
    ])
  })

  it(`gives a run with no issue no issue aliases`, () => {
    expect(runEntry(run(`a`), `Lead run, 12 Nov 10:00`).aliases)
      .toEqual([`done`, `Done`, `lead`, `Lead run`])
  })
})

describe(`searchHits`, () => {
  const runs = [
    run(`fin`, { project: `financy`, issue: `spy4x/financy#104` }),
    run(`seed`, { project: `seed`, issue: `spy4x/seed#7` }),
  ]
  const entries = runs.map((one) => runEntry(one, one.issue!))

  it(`finds every run for an empty search`, () => {
    expect(searchHits(`  `, entries)).toBeNull()
  })

  it(`finds a project through a typo and through the wrong keyboard layout`, () => {
    expect([...searchHits(`finacy`, entries)!].map((one) => one.id)).toEqual([`fin`])
    expect([...searchHits(`аштфтсн`, entries)!].map((one) => one.id)).toEqual([`fin`])
  })

  it(`finds a run with no issue by its project`, () => {
    const lead = run(`lead`, { project: `zond` })
    const hits = searchHits(`zond`, [...entries, runEntry(lead, `Lead run, 12 Nov 10:00`)])
    expect([...hits!].map((one) => one.id)).toEqual([`lead`])
  })

  it(`finds a run by its bare issue number`, () => {
    expect([...searchHits(`7`, entries)!].map((one) => one.id)).toEqual([`seed`])
  })
})

describe(`periodStart`, () => {
  it(`counts today from the reader's midnight and the others back from now`, () => {
    const midnight = NOW - 3 * 60 * 60 * 1000
    expect(periodStart(`today`, NOW, midnight)).toBe(midnight)
    expect(periodStart(`7d`, NOW, midnight)).toBe(NOW - 7 * DAY)
    expect(periodStart(`30d`, NOW, midnight)).toBe(NOW - 30 * DAY)
    expect(periodStart(`all`, NOW, midnight)).toBeNull()
  })
})

describe(`filterRuns`, () => {
  it(`pins running runs at the top, then lists the newest first, a tie to the larger id`, () => {
    const runs = [
      run(`old`, { startedAt: ago(DAY) }),
      run(`b`, { startedAt: ago(1000) }),
      run(`c`, { startedAt: ago(1000) }),
      run(`going`, { status: `running`, startedAt: ago(2 * DAY) }),
    ]
    expect(ids(filterRuns(runs, NO_FILTERS, ALL))).toEqual([`going`, `c`, `b`, `old`])
  })

  it(`keeps any of the chosen statuses`, () => {
    const runs = [run(`m`), run(`f`, { status: `failed` }), run(`t`, { status: `timeout` })]
    expect(ids(filterRuns(runs, filters({ status: [`failed`, `timeout`] }), ALL)))
      .toEqual([`t`, `f`])
  })

  it(`keeps the chosen project and kind only`, () => {
    const runs = [run(`a`), run(`b`, { project: `seed` }), run(`c`, { mode: 4 })]
    expect(ids(filterRuns(runs, filters({ project: `seed` }), ALL))).toEqual([`b`])
    expect(ids(filterRuns(runs, filters({ kind: `plan` }), ALL))).toEqual([`c`])
  })

  it(`drops runs that started before the period and those the search missed`, () => {
    const runs = [run(`new`), run(`old`, { startedAt: ago(8 * DAY) })]
    expect(ids(filterRuns(runs, NO_FILTERS, { hits: null, since: NOW - 7 * DAY }))).toEqual([
      `new`,
    ])
    expect(ids(filterRuns(runs, NO_FILTERS, { hits: new Set([runs[1]]), since: null }))).toEqual([
      `old`,
    ])
  })
})

describe(`menuCounts`, () => {
  const runs = [
    run(`a`),
    run(`b`, { status: `failed` }),
    run(`c`, { status: `failed`, project: `seed` }),
    run(`d`, { mode: 1 }),
  ]

  it(`counts each status among the runs the other filters keep, whatever statuses are ticked`, () => {
    const counts = menuCounts(
      runs,
      filters({ status: [`done`], project: `financy` }),
      ALL,
      `status`,
    )
    expect(Object.fromEntries(counts)).toEqual({ done: 2, failed: 1 })
  })

  it(`counts projects and kinds the same way`, () => {
    const narrowed = filters({ status: [`failed`] })
    expect(Object.fromEntries(menuCounts(runs, narrowed, ALL, `project`)))
      .toEqual({ financy: 1, seed: 1 })
    expect(Object.fromEntries(menuCounts(runs, NO_FILTERS, ALL, `kind`)))
      .toEqual({ lead: 3, read: 1 })
  })
})

describe(`the menus' choices`, () => {
  const runs = [run(`a`, { status: `failed` }), run(`b`, { status: `weird` }), run(`c`)]

  it(`offers known statuses in the spec's order, then unknown ones, keeping a chosen absent one`, () => {
    const choices = statusChoices(runs, [`timeout`])
    expect(choices.indexOf(`done`)).toBeLessThan(choices.indexOf(`failed`))
    expect(choices).toContain(`timeout`)
    expect(choices.at(-1)).toBe(`weird`)
    expect(choices).not.toContain(`running`)
  })

  it(`offers the projects and kinds present, plus the chosen one`, () => {
    expect(projectChoices(runs, `zond`)).toEqual([`financy`, `zond`])
    expect(kindChoices(runs, `write`).map((kind) => kind.value)).toEqual([`lead`, `write`])
  })
})

describe(`hasFilters`, () => {
  it(`is false for no filters and a blank search, true for any one filter`, () => {
    expect(hasFilters(NO_FILTERS)).toBe(false)
    expect(hasFilters(filters({ q: `  ` }))).toBe(false)
    for (
      const over of [{ q: `x` }, { status: [`failed`] }, { project: `seed` }, { kind: `lead` }, {
        period: `7d` as const,
      }]
    ) expect(hasFilters(filters(over))).toBe(true)
  })
})
