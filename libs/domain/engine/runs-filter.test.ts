/** The Runs page's filters: search entries, the search, every menu, the counts, the order and a page. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import en from "@i18n/app/en.ts"
import ar from "@i18n/app/ar.ts"
import type { RunListRow } from "./overview.ts"
import {
  filterRuns,
  hasFilters,
  kindChoices,
  menuCounts,
  NO_FILTERS,
  periodStart,
  projectChoices,
  RUN_PAGE_MAX,
  RUN_PAGE_SIZE,
  runEntry,
  type RunFilters,
  runKey,
  runListPage,
  RunListQuery,
  runPageRequest,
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
  project: `shop`,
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
      run(`a`, { issue: `acme/shop#104`, status: `timeout`, mode: 4 }),
      `#104 Crypto`,
    )
    expect(entry.label).toBe(`#104 Crypto shop`)
    expect(entry.aliases).toEqual([
      `#104`,
      `104`,
      `shop#104`,
      `acme/shop#104`,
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

  it(`adds the status and the kind's name in the reader's language after the English ones`, () => {
    const t = createTranslator({ language: `ar`, catalogs: [{ source: en, translation: ar }] })
    expect(runEntry(run(`a`, { status: `running` }), `x`, t).aliases)
      .toEqual([`running`, `Running`, `lead`, `Lead run`, `قيد التنفيذ`, `تشغيل القائد`])
    expect(runEntry(run(`a`, { status: `weird` }), `x`, t).aliases).toContain(`weird`)
  })
})

describe(`searchHits`, () => {
  const runs = [
    run(`fin`, { project: `shop`, issue: `acme/shop#104` }),
    run(`seed`, { project: `seed`, issue: `spy4x/seed#7` }),
  ]
  const entries = runs.map((one) => runEntry(one, one.issue!))

  it(`finds every run for an empty search`, () => {
    expect(searchHits(`  `, entries)).toBeNull()
  })

  it(`finds a project through a typo and through the wrong keyboard layout`, () => {
    expect([...searchHits(`shpo`, entries)!].map((one) => one.id)).toEqual([`fin`])
    expect([...searchHits(`ырщз`, entries)!].map((one) => one.id)).toEqual([`fin`])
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
      filters({ status: [`done`], project: `shop` }),
      ALL,
      `status`,
    )
    expect(Object.fromEntries(counts)).toEqual({ done: 2, failed: 1 })
  })

  it(`counts projects and kinds the same way`, () => {
    const narrowed = filters({ status: [`failed`] })
    expect(Object.fromEntries(menuCounts(runs, narrowed, ALL, `project`)))
      .toEqual({ shop: 1, seed: 1 })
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
    expect(projectChoices(runs, `zond`)).toEqual([`shop`, `zond`])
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

describe(`runListPage`, () => {
  // Five runs, in the list's order: e (running), then d, c, b, a by start.
  const five = [
    run(`a`, { startedAt: ago(5000) }),
    run(`b`, { startedAt: ago(4000) }),
    run(`c`, { startedAt: ago(3000) }),
    run(`d`, { startedAt: ago(2000) }),
    run(`e`, { status: `running`, startedAt: ago(9000) }),
  ]
  const ask = (over: Partial<Parameters<typeof runListPage>[1]> = {}) => ({
    filters: NO_FILTERS,
    since: null,
    limit: 2,
    after: null,
    ...over,
  })
  const untitled = () => {
    throw new Error(`a page with no search wrote a title`)
  }

  it(`answers the first page and the key the next one starts after`, () => {
    const page = runListPage(five, ask(), untitled)
    expect(ids(page.runs)).toEqual([`e`, `d`])
    expect(page.nextKey).toEqual({ running: false, startedAt: five[3].startedAt, id: `d` })
    expect(page.total).toBe(5)
  })

  it(`answers the rows strictly after the key, and no next key on the last page`, () => {
    const second = runListPage(five, ask({ after: runKey(five[3]) }), untitled)
    expect(ids(second.runs)).toEqual([`c`, `b`])
    const last = runListPage(five, ask({ after: second.nextKey }), untitled)
    expect(ids(last.runs)).toEqual([`a`])
    expect(last.nextKey).toBeNull()
  })

  it(`answers an empty last page, not the first again, for a key past every kept run`, () => {
    const past = runListPage(five, ask({ after: runKey(five[0]) }), untitled)
    expect(past.runs).toEqual([])
    expect(past.nextKey).toBeNull()
    expect(past.total).toBe(5)
  })

  it(`answers no next key when the last page is exactly full`, () => {
    expect(runListPage(five, ask({ limit: 5 }), untitled).nextKey).toBeNull()
  })

  it(`does not shift the next page when a run starts or goes after the first page was read`, () => {
    const first = runListPage(five, ask(), untitled)
    const later = [...five.filter((one) => one.id !== `d`), run(`f`, { startedAt: ago(0) })]
    expect(ids(runListPage(later, ask({ after: first.nextKey }), untitled).runs))
      .toEqual([`c`, `b`])
  })

  it(`finds a run by the title line it is given, and writes titles only for a search`, () => {
    const titles = new Map([[`a`, `Lead run, 12 Nov 09:58`]])
    const page = runListPage(
      five,
      ask({ filters: filters({ q: `12 Nov 09:58` }) }),
      (one) => titles.get(one.id) ?? `Lead run, 1 Jan 00:00`,
    )
    expect(ids(page.runs)).toEqual([`a`])
    // With no search, no title is written: `untitled` throws when asked.
    expect(runListPage(five, ask(), untitled).total).toBe(5)
  })

  it(`counts and offers choices as the menus' own functions do, over every run`, () => {
    const runs = [...five, run(`s`, { project: `seed`, status: `failed`, mode: 1 })]
    const chosen = filters({ status: [`failed`], project: `zond` })
    const page = runListPage(runs, ask({ filters: chosen }), untitled)
    const scope = { hits: null, since: null }
    expect(page.counts).toEqual({
      status: Object.fromEntries(menuCounts(runs, chosen, scope, `status`)),
      project: Object.fromEntries(menuCounts(runs, chosen, scope, `project`)),
      kind: Object.fromEntries(menuCounts(runs, chosen, scope, `kind`)),
    })
    expect(page.choices).toEqual({
      status: statusChoices(runs, [`failed`]),
      project: [`seed`, `shop`, `zond`],
      kind: [`lead`, `read`],
    })
    expect(page.total).toBe(0)
  })

  it(`drops the runs that started before the period's start`, () => {
    expect(ids(runListPage(five, ask({ limit: 9, since: NOW - 3500 }), untitled).runs))
      .toEqual([`d`, `c`])
  })
})

describe(`RunListQuery`, () => {
  const parse = (query: Record<string, string>) => {
    const out = RunListQuery(query)
    return out instanceof type.errors ? null : runPageRequest(out)
  }

  it(`reads every filter, the period's start and the size`, () => {
    expect(parse({
      q: `#104`,
      status: `failed,timeout`,
      project: `seed`,
      kind: `plan`,
      since: `2026-11-12T00:00:00.000Z`,
      tz: `Asia/Ho_Chi_Minh`,
      locale: `en-GB`,
      hour: `h23`,
      limit: `20`,
    })).toEqual({
      filters: {
        q: `#104`,
        status: [`failed`, `timeout`],
        project: `seed`,
        kind: `plan`,
        period: `all`,
      },
      since: Date.parse(`2026-11-12T00:00:00.000Z`),
      limit: 20,
      after: null,
    })
  })

  it(`takes no input as every run, one default page`, () => {
    expect(parse({})).toEqual({
      filters: NO_FILTERS,
      since: null,
      limit: RUN_PAGE_SIZE,
      after: null,
    })
  })

  it(`cuts a larger limit to the most a page holds`, () => {
    expect(parse({ limit: `999999` })?.limit).toBe(RUN_PAGE_MAX)
  })

  it(`takes an interface language it ships and refuses any other`, () => {
    expect(RunListQuery({ lang: `pt-BR` })).toEqual({ lang: `pt-BR` })
    for (const lang of [`xx`, `<b>`, ``, `EN`]) expect(parse({ lang })).toBeNull()
  })

  it(`refuses a limit that is no whole number from 1`, () => {
    for (const limit of [`0`, `-1`, `1.5`, `abc`, ``, `1000000`]) {
      expect(parse({ limit })).toBeNull()
    }
  })

  it(`refuses a search longer than the most it takes`, () => {
    expect(parse({ q: `x`.repeat(200) })).not.toBeNull()
    expect(parse({ q: `x`.repeat(201) })).toBeNull()
  })

  it(`refuses a since that is no ISO time`, () => {
    expect(parse({ since: `yesterday` })).toBeNull()
  })

  it(`refuses an unknown time zone, a malformed locale and an unknown clock`, () => {
    expect(parse({ tz: `Mars/Olympus` })).toBeNull()
    expect(parse({ locale: `not a tag!` })).toBeNull()
    expect(parse({ hour: `h11` })).toBeNull()
  })

  it(`takes a status, project or kind no run has, which then finds nothing`, () => {
    expect(parse({ status: `Weird`, project: `nope`, kind: `nope` })?.filters)
      .toEqual(filters({ status: [`Weird`], project: `nope`, kind: `nope` }))
  })
})
