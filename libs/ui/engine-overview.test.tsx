/**
 * The dashboard screen, `EngineOverviewScreen`: what it renders from an overview (server-rendered
 * HTML), and the retry a person presses when the read failed (happy-dom).
 */
import { expect } from "@std/expect"
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { renderToString } from "preact-render-to-string"
import type { EngineOverview, EngineRun, WaitingRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { EngineOverviewScreen, perHundred, spendTone } from "./engine-overview-screen.tsx"
import { duration, queueCounts, TEXT, usd } from "./engine-overview-text.ts"

const NOW = `2026-11-12T10:00:00.000Z`
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()
const RUN_ID = `01900000-0000-7000-8000-000000000001`

const run = (over: Partial<EngineRun> = {}): EngineRun => ({
  id: RUN_ID,
  name: `lead`,
  project: `seed`,
  mode: 3,
  title: `Fix the sync`,
  parent: null,
  parentIssue: null,
  issue: `spy4x/seed#12`,
  status: `done`,
  startedAt: ago(90),
  endedAt: ago(18),
  costUsd: 4.2,
  reviewRounds: 2,
  ciWaitSec: 300,
  ...over,
})

const row = (over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title: `Pick a database`,
  url: null,
  issue: `spy4x/seed#3`,
  runId: RUN_ID,
  reason: ``,
  since: ago(120),
  ask: true,
  ...over,
})

function overview(over: Partial<EngineOverview> = {}): EngineOverview {
  return {
    now: NOW,
    empty: false,
    banner: {
      now: NOW,
      paused: null,
      todayUsd: 12.5,
      budgetUsd: 200,
      runs: [],
      stalls: [],
      lastImport: ago(5),
    },
    todayUsd: 12.5,
    kpis: {
      merged7: 3,
      cost7: 60,
      merged30: 0,
      cost30: 0,
      runsToday: 4,
      runningNow: 1,
      failed7: 2,
    },
    daily: { days: [`2026-11-11`, `2026-11-12`], kinds: { headless: [10, 12.5] } },
    runs: [run()],
    waiting: { rows: [], checkedAt: ago(3), failures: [] },
    queue: {
      counts: { done: 30, blocked: 1, queued: 5 },
      open: [{
        issue: `spy4x/seed#40`,
        title: `Add export`,
        status: `waiting`,
        reason: null,
        attempts: 1,
        prs: [`https://github.com/spy4x/seed/pull/41`, `javascript:alert(1)`],
        waitsOn: [`spy4x/seed#39`],
      }],
    },
    ...over,
  }
}

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

function html(data: EngineOverview | null, error: string | null = null): string {
  return renderToString(
    <FormatContext.Provider value={formats}>
      <EngineOverviewScreen overview={data} error={error} onRetry={() => {}} />
    </FormatContext.Provider>,
  )
}

/** The text of the HTML, tags dropped and spaces collapsed. */
const text = (markup: string) => markup.replace(/<[^>]+>/g, ` `).replace(/\s+/g, ` `)

describe(`EngineOverviewScreen`, () => {
  it(`starts with the page header and shows a loading state before the overview arrives`, () => {
    const markup = html(null)
    expect(markup).toContain(`data-e2e="engine-overview-title"`)
    expect(markup).toContain(`data-e2e="engine-overview-loading"`)
  })

  it(`titles the page Dashboard, or the title it is given`, () => {
    const title = (markup: string) => /<h1[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(markup)?.[1]
    expect(title(html(null))).toBe(`Dashboard`)
    const named = renderToString(
      <FormatContext.Provider value={formats}>
        <EngineOverviewScreen
          overview={null}
          error={null}
          onRetry={() => {}}
          title={TEXT.adminTitle}
        />
      </FormatContext.Provider>,
    )
    expect(title(named)).toBe(`Engine`)
  })

  it(`says nothing needs the owner when the banner is empty`, () => {
    expect(text(html(overview()))).toContain(`Nothing needs you.`)
  })

  it(`shows the first-run notice instead of the banner while nothing was ever recorded`, () => {
    const markup = text(html(overview({ empty: true })))
    expect(markup).toContain(`No runs yet.`)
    expect(markup).toContain(`The lead starts a run on the next tick, every 30 minutes.`)
    expect(markup).not.toContain(`Nothing needs you.`)
  })

  it(`lists the pause, the spent budget and a failed expensive run in the banner`, () => {
    const markup = text(html(overview({
      banner: {
        ...overview().banner,
        paused: `two failures`,
        todayUsd: 250,
        runs: [{
          id: RUN_ID,
          issue: `spy4x/seed#12`,
          status: `failed`,
          startedAt: ago(30),
          costUsd: 140,
        }],
      },
    })))
    expect(markup).toContain(`Needs you`)
    expect(markup).toContain(`The lead is paused: two failures.`)
    expect(markup).toContain(`Today's budget is spent: $250 of $200.`)
    expect(markup).toContain(`failed and cost $140.`)
  })

  it(`shows today's spend against the budget`, () => {
    expect(text(html(overview()))).toContain(`Spent $13 of $200`)
  })

  it(`shows the key figures with merged per $100 and a dash when nothing merged`, () => {
    const markup = text(html(overview()))
    expect(markup).toContain(`5.0`)
    expect(markup).toContain(`3 issues for $60`)
    expect(markup).toContain(`No merged issues yet`)
    expect(markup).toContain(`1 running now`)
  })

  it(`lists a run with its title, issue, project, duration, review rounds and CI wait`, () => {
    const markup = text(html(overview()))
    expect(markup).toContain(`Fix the sync`)
    expect(markup).toContain(`#12`)
    expect(markup).toContain(`seed`)
    expect(markup).toContain(`1 hr, 12 min · 2 review rounds · CI wait 5 min`)
    expect(markup).toContain(`$4.20`)
  })

  it(`names a run without an issue by its mode and flags one over $100`, () => {
    const markup = text(html(overview({
      runs: [run({ issue: null, title: null, mode: 4, costUsd: 120, project: `workspace` })],
    })))
    expect(markup).toContain(`Planning run,`)
    expect(markup).toContain(`Over $100`)
    expect(markup).toContain(`Other sessions`)
  })

  it(`shows the queue counts in order and links only the owner's PRs`, () => {
    const markup = html(overview())
    expect(text(markup)).toContain(`1 blocked · 5 queued · 30 done`)
    expect(markup).toContain(`href="https://github.com/spy4x/seed/pull/41"`)
    expect(markup).not.toContain(`href="javascript:`)
    expect(text(markup)).toContain(`Waits on #39`)
  })

  it(`says nothing waits when GitHub was checked and the list is empty`, () => {
    expect(text(html(overview()))).toContain(`Nothing is waiting on you.`)
  })

  it(`explains an empty list when GitHub was never checked`, () => {
    const markup = text(html(overview({ waiting: { rows: [], checkedAt: null, failures: [] } })))
    expect(markup).toContain(`Can't show what's waiting on you`)
    expect(markup).not.toContain(`Nothing is waiting on you.`)
  })

  it(`warns when the last check is older than 30 minutes, and names a repo it could not read`, () => {
    const markup = text(html(overview({
      waiting: {
        rows: [],
        checkedAt: ago(31),
        failures: [{ repo: `spy4x/seed`, at: ago(31), error: `HTTP 502` }],
      },
    })))
    expect(markup).toContain(`The tick may have stopped`)
    expect(markup).toContain(`Could not read GitHub for spy4x/seed`)
  })

  it(`groups waiting rows by project, oldest group first, five rows each and a count of the rest`, () => {
    const rows = [
      row({ project: `financy`, since: ago(500), kind: `blocked`, ask: false }),
      ...Array.from({ length: 7 }, (_, i) => row({ title: `Ask ${i}`, since: ago(400 - i) })),
    ]
    const markup = html(overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }))
    const plain = text(markup)
    expect(plain).toContain(`8 items in 2 projects.`)
    expect(plain.indexOf(`financy`)).toBeLessThan(plain.indexOf(`Ask 0`))
    expect(markup.match(/data-e2e="engine-waiting-row"/g)).toHaveLength(6)
    expect(plain).toContain(`2 more`)
  })

  it(`links a waiting row to GitHub only, never to another address`, () => {
    const markup = html(overview({
      waiting: {
        rows: [
          row({
            kind: `gate-failed`,
            url: `https://github.com/spy4x/seed/pull/9`,
            issue: null,
            ask: true,
          }),
          row({ kind: `info`, url: `javascript:alert(1)`, issue: null, title: `Evil` }),
        ],
        checkedAt: ago(3),
        failures: [],
      },
    }))
    expect(markup).toContain(`href="https://github.com/spy4x/seed/pull/9"`)
    expect(markup).not.toContain(`href="javascript:`)
    expect(text(markup)).toContain(`Evil`)
    expect(text(markup)).toContain(`Gate failed`)
  })

  it(`shows a kind of session named __proto__ as its own series without failing`, () => {
    const daily = { days: [`2026-11-12`], kinds: JSON.parse(`{"__proto__":[1]}`) }
    expect(() => html(overview({ daily }))).not.toThrow()
  })
})

describe(`dashboard formats`, () => {
  it(`writes dollars with cents below $10 only`, () => {
    expect([usd(0), usd(4.2), usd(142.4)]).toEqual([`$0`, `$4.20`, `$142`])
  })

  it(`writes durations the way Intl.DurationFormat does in short English`, () => {
    expect([duration(0), duration(45), duration(3600), duration(4320)]).toEqual([
      `0 sec`,
      `45 sec`,
      `1 hr`,
      `1 hr, 12 min`,
    ])
  })

  it(`puts known queue statuses first, then the rest`, () => {
    expect(queueCounts({ odd: 2, done: 1, blocked: 3 })).toBe(`3 blocked · 1 done · 2 odd`)
  })

  it(`colours the meter warning from 75% and danger once the budget is spent`, () => {
    expect([spendTone(10, 100), spendTone(75, 100), spendTone(100, 100)]).toEqual([
      `primary`,
      `warning`,
      `danger`,
    ])
  })

  it(`gives merged per $100 to one decimal`, () => {
    expect(perHundred(3, 60)).toEqual({ value: `5.0`, sub: `3 issues for $60` })
  })
})

describe(`EngineOverviewScreen in a browser`, () => {
  const window = new Window({ url: `http://app.localhost/` })
  const own = { document: globalThis.document }
  beforeAll(() => {
    Object.assign(globalThis, { document: window.document })
  })
  afterAll(async () => {
    Object.assign(globalThis, own)
    await window.happyDOM.close()
  })

  it(`shows the error and reads again when the person presses Try again`, async () => {
    let retries = 0
    const root = document.createElement(`div`)
    document.body.append(root)
    await act(() =>
      render(
        <EngineOverviewScreen overview={null} error="HTTP 500" onRetry={() => retries++} />,
        root,
      )
    )
    expect(root.querySelector(`[data-e2e="engine-overview-error"]`)?.textContent).toContain(
      `Can't read the dashboard.`,
    )
    const button = [...root.querySelectorAll(`button`)].find((b) => b.textContent === `Try again`)
    if (!button) throw new Error(`no Try again button`)
    await act(() => button.click())
    expect(retries).toBe(1)
    await act(() => render(null, root))
  })
})
