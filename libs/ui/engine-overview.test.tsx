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
import type { AdminOverview, EngineAcrossProjects, EngineRun, WaitingRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ADMIN_ENGLISH, ENGLISH, PSEUDO } from "./shell/i18n-testing.ts"
import {
  EngineOverviewScreen,
  type EngineOverviewScreenProps,
  perHundred,
} from "./engine-overview-screen.tsx"
import { spendTone } from "./engine-parts.tsx"
import { isolate } from "@spy4x/preact-ui/bdi"
import { duration, queueCounts, queueSource, queueStatus, usd } from "./engine-overview-text.ts"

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
  costMicros: 4_200_000,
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
  options: [],
  context: ``,
  since: ago(120),
  ask: true,
  pushedAt: null,
  askId: null,
  answer: null,
  ...over,
})

function overview(over: Partial<AdminOverview> = {}): AdminOverview {
  return {
    now: NOW,
    project: null,
    repo: null,
    projects: [],
    empty: false,
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 12_500_000,
      limitsUsd: 200,
      held: [],
      runs: [],
      stalls: [],
      lastImport: ago(5),
    },
    todayMicros: 12_500_000,
    kpis: {
      merged7: 3,
      cost7Micros: 60_000_000,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 4,
      runningNow: 1,
      failed7: 2,
    },
    daily: { days: [`2026-11-11`, `2026-11-12`], kinds: { headless: [10_000_000, 12_500_000] } },
    runs: [run()],
    running: [],
    anyLeadLimit: true,
    leadLimit: null,
    spend7Micros: null,
    account: null,
    review: null,
    waiting: { rows: [], checkedAt: ago(3), failures: [] },
    queue: {
      counts: { done: 30, blocked: 1, queued: 5 },
      open: [{
        issue: `spy4x/seed#40`,
        title: `Add export`,
        status: `waiting`,
        source: `p1`,
        reason: null,
        skipped: null,
        attempts: 1,
        prs: [`https://github.com/spy4x/seed/pull/41`, `javascript:alert(1)`],
        waitsOn: [`spy4x/seed#39`],
        blockers: [],
      }],
    },
    acrossProjects: null,
    ...over,
  }
}

const LINKS = { runHref: (id: string) => `/runs/${id}` }

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

function html(
  data: AdminOverview | null,
  error: string | null = null,
  props: Partial<EngineOverviewScreenProps> = {},
): string {
  return renderToString(
    <FormatContext.Provider value={formats}>
      <EngineOverviewScreen
        overview={data}
        error={error}
        onRetry={() => {}}
        links={LINKS}
        {...props}
      />
    </FormatContext.Provider>,
  )
}

/** A project page of `seed`, as the API answers it. */
const seedPage = (over: Partial<AdminOverview> = {}) =>
  overview({ project: `seed`, projects: [`seed`, `shop`], ...over })

/** The text of the HTML, tags dropped and spaces collapsed. A quoted attribute may hold a `>`. */
const text = (markup: string) => markup.replace(/<(?:"[^"]*"|[^">])+>/g, ` `).replace(/\s+/g, ` `)

describe(`EngineOverviewScreen`, () => {
  it(`starts with the page header and shows a loading state before the overview arrives`, () => {
    const markup = html(null)
    expect(markup).toContain(`data-e2e="engine-overview-title"`)
    expect(markup).toContain(`data-e2e="engine-overview-loading"`)
  })

  it(`titles the page Now, or the title it is given`, () => {
    const title = (markup: string) => /<h1[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(markup)?.[1]
    expect(title(html(null))).toBe(`Now`)
    const named = renderToString(
      <FormatContext.Provider value={formats}>
        <EngineOverviewScreen
          overview={null}
          error={null}
          onRetry={() => {}}
          title={ADMIN_ENGLISH.t(`AdminNav.engine`)}
          links={LINKS}
        />
      </FormatContext.Provider>,
    )
    expect(title(named)).toBe(`Engine`)
  })

  it(`says there are no alarms when the banner is empty`, () => {
    expect(text(html(overview()))).toContain(`No alarms.`)
  })

  it(`shows the first-run notice instead of the banner while nothing was ever recorded`, () => {
    const markup = text(html(overview({ empty: true })))
    expect(markup).toContain(`No runs yet.`)
    expect(markup).toContain(`The lead starts a run on the next tick, every 30 minutes.`)
    expect(markup).not.toContain(`No alarms.`)
  })

  it(`lists the pause and a failed expensive run in the banner, and no spent-money alarm`, () => {
    const markup = text(html(overview({
      banner: {
        ...overview().banner,
        paused: `moving to a new server`,
        todayMicros: 250_000_000,
        runs: [{
          id: RUN_ID,
          issue: `spy4x/seed#12`,
          project: `seed`,
          status: `failed`,
          startedAt: ago(30),
          costMicros: 140_000_000,
        }],
      },
    })))
    expect(markup).toContain(`Alarms`)
    expect(markup).toContain(
      `The lead is paused: moving to a new server. No new lead starts until the pause is lifted.`,
    )
    expect(markup).not.toContain(`agent-run unpause`)
    expect(markup).not.toContain(`is spent`)
    expect(markup).toContain(`failed and cost $140.`)
  })

  it(`lists a run that cost over $100 without failing as its cost alone, and none at $100`, () => {
    const banner = (costMicros: number) =>
      text(html(overview({
        banner: {
          ...overview().banner,
          runs: [{
            id: RUN_ID,
            issue: `spy4x/seed#12`,
            project: `seed`,
            status: `done`,
            startedAt: ago(30),
            costMicros,
          }],
        },
      })))
    const over = banner(140_000_000)
    // The whole banner holds that one sentence; the page has other "failed" words (KPIs, queue).
    expect(over).toContain(`Alarms Run on #12, 12 Nov 09:30 cost $140. Needs you`)
    expect(over).not.toContain(`09:30 failed`)
    const at = banner(100_000_000)
    expect(at).not.toContain(`Run on #12`)
    expect(at).toContain(`No alarms.`)
  })

  it(`says on a run's card which run it picks up from, and nothing without a parent`, () => {
    const card = (over: Partial<EngineRun>) => text(html(overview({ runs: [run(over)] })))
    const parent = `01900000-0000-7000-8000-000000000002`
    expect(card({ parent, parentIssue: `spy4x/seed#7` })).toContain(`picks up from the run on #7`)
    expect(card({ parent, parentIssue: null })).toContain(`picks up from an earlier run`)
    const none = card({})
    expect(none).not.toContain(`picks up from`)
  })

  it(`links each lead run's title to that run's page`, () => {
    const markup = html(overview())
    expect(markup).toContain(`data-e2e="engine-run-link"`)
    expect(markup).toContain(`href="/runs/${RUN_ID}"`)
  })

  it(`shows today's spend against the group limits' sum`, () => {
    expect(text(html(overview()))).toContain(`Spent $13 of $200`)
  })

  it(`draws today's spend as a bar against the group limits' sum`, () => {
    const today = card(html(overview()), `engine-today`)
    expect(today).toContain(`id="engine-today-spent"`)
    expect(text(today)).toContain(`$13 of $200`)
  })

  it(`shows only today's spend, with no "of $0" and no bar, with no group limit`, () => {
    const banner = { ...overview().banner, limitsUsd: 0 }
    const today = card(html(overview({ banner })), `engine-today`)
    expect(today).toContain(`data-e2e="engine-today-usd">$13</p>`)
    expect(text(today)).not.toContain(` of `)
    expect(today).not.toContain(`id="engine-today-spent"`)
    expect(today).not.toContain(`progress`)
  })

  it(`plots spend per day in dollars on the group limits' scale`, () => {
    // $10 and $12.50 in micros, on the 0–$240 scale a $200 sum of limits sets.
    expect(card(html(overview()), `engine-daily`)).toContain(`d="M0.0,958.3 L1000.0,947.9"`)
  })

  it(`draws the group limits' sum as a line on the daily chart`, () => {
    const daily = card(html(overview()), `engine-daily`)
    expect(daily).toContain(`data-chart-reference`)
    expect(text(daily)).toContain(`Group limits $200`)
  })

  it(`draws no group limits line on the daily chart with no group limit`, () => {
    const banner = { ...overview().banner, limitsUsd: 0 }
    const daily = card(html(overview({ banner })), `engine-daily`)
    expect(daily).not.toContain(`data-chart-reference`)
    expect(text(daily)).not.toContain(`Group limits`)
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
    expect(markup).toContain(`1 h 12 min · 2 review rounds · CI wait 5 min`)
    expect(markup).toContain(`$4.20`)
  })

  it(`names a run without an issue by its mode and flags one over $100`, () => {
    const markup = text(html(overview({
      runs: [
        run({ issue: null, title: null, mode: 4, costMicros: 120_000_000, project: `workspace` }),
      ],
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

  it(`says under a queued or claimed item's title why it is queued, never on a waiting one`, () => {
    const base = overview().queue
    const item = (issue: string, status: string, source: string) => ({
      ...base.open[0],
      issue,
      status,
      source,
      prs: [],
      waitsOn: [],
    })
    const markup = text(html(overview({
      queue: {
        ...base,
        open: [
          item(`spy4x/seed#50`, `queued`, `milestone:Beta 2`),
          item(`spy4x/seed#51`, `claimed`, `backlog`),
          item(`spy4x/seed#52`, `waiting`, `p1`),
        ],
      },
    })))
    expect(markup).toContain(`Part of the milestone ${isolate(`Beta 2`)}.`)
    expect(markup).toContain(`From the backlog.`)
    expect(markup).not.toContain(`Labelled critical`)
  })

  it(`says nothing waits when GitHub was checked and the list is empty`, () => {
    expect(text(html(overview()))).toContain(`Nothing needs you.`)
  })

  it(`explains an empty list when GitHub was never checked`, () => {
    const markup = text(html(overview({ waiting: { rows: [], checkedAt: null, failures: [] } })))
    expect(markup).toContain(`Can't show what needs you`)
    expect(markup).not.toContain(`Nothing needs you.`)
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
    expect(markup).toContain(`Couldn't read GitHub for spy4x/seed`)
  })

  it(`groups waiting rows by project, oldest group first, five rows each and a count of the rest`, () => {
    const rows = [
      row({ project: `shop`, since: ago(500), kind: `blocked`, ask: false }),
      ...Array.from({ length: 7 }, (_, i) => row({ title: `Ask ${i}`, since: ago(400 - i) })),
    ]
    const markup = html(overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }))
    const plain = text(markup)
    expect(plain).toContain(`8 items in 2 projects.`)
    expect(plain.indexOf(`shop`)).toBeLessThan(plain.indexOf(`Ask 0`))
    expect(markup.match(/data-e2e="engine-waiting-row"/g)).toHaveLength(6)
    expect(plain).toContain(`2 more`)
  })

  it(`counts only unanswered waiting rows in the caption, still listing the answered ones`, () => {
    const answer = { id: RUN_ID, kind: `done`, option: null, note: null, at: ago(5) } as const
    const rows = [
      row({ project: `shop`, since: ago(500), kind: `blocked`, ask: false, answer }),
      row({ title: `Ask 0`, since: ago(400) }),
      row({ title: `Ask 1`, since: ago(300) }),
    ]
    const markup = html(overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }))
    expect(text(markup)).toContain(`2 items in 1 project.`)
    expect(markup.match(/data-e2e="engine-waiting-row"/g)).toHaveLength(3)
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
    const daily = { days: [`2026-11-12`], kinds: JSON.parse(`{"__proto__":[1000000]}`) }
    expect(() => html(overview({ daily }))).not.toThrow()
  })
})

describe(`EngineOverviewScreen in another language`, () => {
  /** The overview's text rendered in `en-XA`, whose every catalog message is marked `⟦ ⟧`. */
  const pseudo = (data: AdminOverview) =>
    text(renderToString(
      <I18nContext.Provider value={PSEUDO}>
        <FormatContext.Provider value={formats}>
          <EngineOverviewScreen overview={data} error={null} onRetry={() => {}} links={LINKS} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
    ))
  const waiting = (rows: WaitingRow[]) => ({ rows, checkedAt: ago(3), failures: [] })

  it(`translates the card titles, the queue's counts and the kinds of session`, () => {
    const markup = pseudo(overview())
    expect(markup).toContain(PSEUDO.t(`EngineOverview.runsTitle`))
    expect(markup).toContain(PSEUDO.t(`EngineOverview.queueTitle`))
    expect(markup).toContain(PSEUDO.t(`QueueCount.blocked`, { count: 1 }))
    expect(markup).toContain(PSEUDO.t(`SessionKind.headless`))
    expect(markup).not.toContain(`Lead runs`)
  })

  it(`words one waiting item in the singular and two in the plural`, () => {
    const one = pseudo(overview({ waiting: waiting([row()]) }))
    expect(one).toContain(PSEUDO.t(`EngineOverview.waitingCount`, {
      items: PSEUDO.t(`EngineOverview.items`, { count: 1 }),
      projects: PSEUDO.t(`EngineOverview.projectCount`, { count: 1 }),
    }))
    const two = pseudo(overview({ waiting: waiting([row(), row({ project: `shop` })]) }))
    expect(two).toContain(PSEUDO.t(`EngineOverview.waitingCount`, {
      items: PSEUDO.t(`EngineOverview.items`, { count: 2 }),
      projects: PSEUDO.t(`EngineOverview.projectCount`, { count: 2 }),
    }))
    expect(PSEUDO.t(`EngineOverview.items`, { count: 1 }))
      .not.toBe(PSEUDO.t(`EngineOverview.items`, { count: 2 }).replace(`2`, `1`))
  })

  it(`translates a queue item's status and a blocked row's mark`, () => {
    const markup = pseudo(overview({
      waiting: waiting([row({ kind: `blocked`, ask: false })]),
    }))
    expect(markup).toContain(PSEUDO.t(`QueueStatus.waiting`))
    expect(markup).toContain(PSEUDO.t(`QueueStatus.blocked`))
  })
})

describe(`queueStatus`, () => {
  it(`gives each known status its own words and line`, () => {
    for (const status of [`blocked`, `waiting`, `claimed`, `queued`] as const) {
      const label = queueStatus(status, null, PSEUDO)
      expect(label.text).toBe(PSEUDO.t(`QueueStatus.${status}`))
      expect(label.title).toBe(PSEUDO.t(`QueueStatus.${status}Line`))
    }
  })

  it(`marks a claimed or queued item parked when its reason says so, never a blocked one`, () => {
    expect(queueStatus(`queued`, `parked: slow CI`, PSEUDO)).toEqual({
      text: PSEUDO.t(`RunStatus.parked`),
      status: `parked`,
      title: PSEUDO.t(`RunStatus.parkedLine`),
    })
    expect(queueStatus(`blocked`, `parked: slow CI`, PSEUDO).status).toBe(`blocked`)
  })

  it(`shows an unknown status as its own word`, () => {
    expect(queueStatus(`odd`, null, PSEUDO)).toEqual({ text: `odd`, status: `queued` })
  })
})

describe(`queueSource`, () => {
  it(`gives each source the planner writes its own line`, () => {
    const cases: [string, string, Record<string, string>?][] = [
      [`p1`, `QueueSource.p1`],
      [`p1-tooling`, `QueueSource.p1Tooling`],
      [`tooling`, `QueueSource.tooling`],
      [`milestone:Beta 2`, `QueueSource.milestone`, { milestone: isolate(`Beta 2`) }],
      [`backlog`, `QueueSource.backlog`],
      [`unblock:acme/shop#99`, `QueueSource.unblock`, { issue: isolate(`acme/shop#99`) }],
    ]
    for (const [source, key, params] of cases) {
      expect(queueSource(source, PSEUDO)).toBe(PSEUDO.t(key, params))
    }
  })

  it(`gives no line for an empty, unknown or half-written source`, () => {
    for (
      const source of [
        ``,
        `github`,
        `backlog:p3-medium`,
        `backlog:p4-low`,
        `backlog:p5-someday`,
        `milestone:`,
        `milestone: `,
        `unblock:`,
      ]
    ) {
      expect(queueSource(source, PSEUDO)).toBeNull()
    }
  })
})

/** A week of the cards across projects: seed has a page, shop none. */
const ACROSS: EngineAcrossProjects = {
  spend: [
    { project: `shop`, micros: 9_000_000, sessions: 1 },
    { project: `seed`, micros: 142_500_000, sessions: 1200 },
    { project: `workspace`, micros: 200_000, sessions: 4 },
  ],
  timeLost: [
    { label: `CI wait`, note: `2 waits`, minutes: 26, tokens: null, micros: 4_000_000 },
    {
      label: `Review round`,
      note: `<script>alert(1)</script>`,
      minutes: 5,
      tokens: 12_400,
      micros: null,
    },
  ],
  slowSteps: [
    { tool: `Bash`, project: `seed`, run: `run #301`, sec: 4500, failed: false },
    { tool: `Agent`, project: `other`, run: `own session`, sec: 45, failed: true },
  ],
  outcomes: [{ status: `done`, runs: 3 }, { status: `timeout`, runs: 1 }],
}

/** The markup of the card stamped `data-e2e="<name>"`, up to the next card. */
function card(markup: string, name: string): string {
  const start = markup.indexOf(`data-e2e="${name}"`)
  if (start === -1) throw new Error(`no card ${name}`)
  const next = markup.indexOf(`<div role="group"`, start)
  return markup.slice(start, next === -1 ? undefined : next)
}

const CARDS = [`engine-spend`, `engine-time-lost`, `engine-slow-steps`, `engine-outcomes`]

describe(`EngineOverviewScreen's cards across projects`, () => {
  const navigate = () => {}
  const markup = html(overview({ projects: [`seed`], acrossProjects: ACROSS }), null, { navigate })

  it(`shows the four cards with the old dashboard's titles, after the queue`, () => {
    const titles = CARDS.map((name) => /<h2[^>]*>([^<]*)</.exec(card(markup, name))?.[1])
    expect(titles).toEqual([
      `Spend by project, 7 days`,
      `Time lost, 7 days`,
      `Slowest steps, 7 days`,
      `Run outcomes, 7 days`,
    ])
    expect(markup.indexOf(`data-e2e="engine-queue"`)).toBeLessThan(
      markup.indexOf(`data-e2e="engine-spend"`),
    )
  })

  it(`breaks a long unbroken word in a card's rows, never in its headers`, () => {
    expect(
      CARDS.map((name) =>
        /<div class="[^"]*\[&amp;_tbody\]:wrap-anywhere\b[^"]*"><table/.test(card(markup, name))
      ),
    )
      .toEqual([true, true, true, true])
  })

  it(`gives each card a named table with a header per column, which a screen reader reads`, () => {
    const headers = (name: string) =>
      [...card(markup, name).matchAll(/<th scope="col"[^>]*>([^<]*)</g)].map((m) => m[1])
    expect(CARDS.map((name) => /<table[^>]*aria-label="([^"]*)"/.exec(card(markup, name))?.[1]))
      .toEqual([
        `Spend by project, last 7 days`,
        `Time lost in the last 7 days`,
        `Slowest steps in the last 7 days`,
        `How the runs of the last 7 days ended`,
      ])
    expect(CARDS.map(headers)).toEqual([
      [`Project`, `Cost`, `Sessions`],
      [`What`, `Time`, `Tokens`, `Cost`],
      [`Step`, `Time`, `Result`],
      [`Outcome`, `Runs`, `Share`],
    ])
  })

  it(`writes each row's numbers in the old dashboard's formats`, () => {
    expect(text(card(markup, `engine-spend`))).toMatch(/seed .*\$143 1,200/)
    expect(text(card(markup, `engine-spend`))).toContain(`Other sessions`)
    expect(text(card(markup, `engine-time-lost`))).toMatch(/CI wait .*2 waits .*26 min – \$4\.00/)
    expect(text(card(markup, `engine-time-lost`))).toMatch(/Review round .*5 min 12,400 –/)
    expect(text(card(markup, `engine-slow-steps`))).toMatch(
      /Bash .*seed · run #301 .*1 h 15 min OK/,
    )
    expect(text(card(markup, `engine-slow-steps`))).toMatch(
      /Agent .*Outside the code folder · own session .*45 sec Failed/,
    )
    expect(text(card(markup, `engine-outcomes`))).toMatch(/Done .*3 75% .*Out of time .*1 25%/)
  })

  it(`shows a lesson's detail as text, never as markup`, () => {
    expect(card(markup, `engine-time-lost`)).not.toContain(`<script>`)
    expect(card(markup, `engine-time-lost`)).toContain(`&lt;script>alert(1)&lt;/script>`)
  })

  it(`links a project with a page to it, and leaves the others as text`, () => {
    const spend = card(markup, `engine-spend`)
    expect([...spend.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1])).toEqual([
      `/projects/seed`,
    ])
  })

  it(`names no project as a link without a router, as in the admin app`, () => {
    const admin = html(overview({ projects: [`seed`], acrossProjects: ACROSS }))
    expect(card(admin, `engine-spend`)).not.toContain(`<a `)
    expect(text(card(admin, `engine-spend`))).toContain(`seed`)
  })

  it(`says what each card would show when the week has nothing`, () => {
    const empty = html(overview({
      acrossProjects: { spend: [], timeLost: [], slowSteps: [], outcomes: [] },
    }))
    expect(CARDS.map((name) => card(empty, name).includes(`data-widget-status="empty"`))).toEqual(
      [true, true, true, true],
    )
    expect(CARDS.map((name) => /<p[^>]*>([^<]*)<\/p>/.exec(card(empty, name))?.[1])).toEqual([
      `No sessions imported yet.`,
      `None in the last 7 days.`,
      `None in the last 7 days.`,
      `No run ended in the last 7 days.`,
    ])
  })

  it(`leaves the cards out on a project's page`, () => {
    const page = html(seedPage(), null, { project: `seed`, navigate })
    for (const name of CARDS) expect(page).not.toContain(`data-e2e="${name}"`)
  })
})

describe(`EngineOverviewScreen of one project`, () => {
  const navigate = () => {}

  it(`titles the page with the project's name and links back to Now`, () => {
    const markup = html(seedPage(), null, { project: `seed`, navigate })
    expect(/<h1[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(markup)?.[1]).toBe(`seed`)
    expect(text(markup)).toContain(`Runs, queue and spend for seed`)
    expect(markup).toMatch(/<a aria-label="Now" data-e2e="page-back" href="\/"/)
  })

  it(`draws the given action in the page header, where the lead limit stepper goes`, () => {
    const action = <span data-e2e="lead-limit" />
    const markup = html(seedPage(), null, { project: `seed`, navigate, action })
    expect(markup).toMatch(/<header[^>]*>[\s\S]*data-e2e="lead-limit"[\s\S]*<\/header>/)
  })

  it(`leaves out today's spend, the project list and each run's project`, () => {
    const markup = html(seedPage(), null, { project: `seed`, navigate })
    expect(markup).not.toContain(`data-e2e="engine-today"`)
    expect(markup).not.toContain(`data-e2e="engine-projects"`)
    expect(markup).toContain(`data-e2e="engine-kpis"`)
    expect(text(markup)).not.toMatch(/#12 · seed ·/)
    expect(markup).not.toContain(`href="/projects/`)
  })

  it(`lists what waits in one list with its count, and says when nothing does`, () => {
    const rows = Array.from(
      { length: 7 },
      (_, i) => row({ title: `Ask ${i}`, since: ago(400 - i) }),
    )
    const markup = html(seedPage({ waiting: { rows, checkedAt: ago(3), failures: [] } }), null, {
      project: `seed`,
    })
    expect(text(markup)).toContain(`7 items.`)
    expect(markup.match(/data-e2e="engine-waiting-row"/g)).toHaveLength(7)
    expect(markup).not.toContain(`data-e2e="engine-waiting-group"`)
    expect(text(html(seedPage(), null, { project: `seed` }))).toContain(
      `Nothing in seed needs you.`,
    )
  })

  it(`names the project in the daily chart's label`, () => {
    expect(html(seedPage(), null, { project: `seed` })).toContain(
      `Spend per day for the last 30 days, by kind of session, seed only`,
    )
  })

  it(`says no project has that name, and links to all projects`, () => {
    const markup = html(null, `Project not found`, { project: `gone`, notFound: true, navigate })
    expect(text(markup)).toContain(`Project not found`)
    expect(text(markup)).toContain(`No project is called &quot;gone&quot;.`)
    expect(markup).toMatch(/<a [^>]*min-h-11[^>]*>Go to all projects<\/a>/)
    expect(markup).not.toContain(`data-e2e="engine-overview-error"`)
  })
})

describe(`dashboard formats`, () => {
  it(`writes dollars with cents below $10 only`, () => {
    expect([usd(0), usd(4.2), usd(142.4)]).toEqual([`$0`, `$4.20`, `$142`])
  })

  it(`writes durations in the short units Now uses for ages`, () => {
    expect([duration(0), duration(45), duration(3600), duration(4320)]).toEqual([
      `0 sec`,
      `45 sec`,
      `1 h`,
      `1 h 12 min`,
    ])
  })

  it(`keeps the English units for an English interface language`, () => {
    expect(duration(4320, `en`)).toBe(`1 h 12 min`)
    expect(duration(45, `en-GB`)).toBe(`45 sec`)
  })

  it(`writes seconds under a minute in another interface language`, () => {
    expect(duration(45, `ar`)).toBe(`45 ث`)
  })

  it(`writes rounded minutes alone in another interface language`, () => {
    expect(duration(120, `ar`)).toBe(`2 د`)
  })

  it(`writes hours and minutes in another interface language`, () => {
    expect(duration(4320, `ar`)).toBe(`1 س و12 د`)
  })

  it(`leaves out a zero minutes part in another interface language`, () => {
    expect(duration(3600, `ar`)).toBe(`1 س`)
  })

  it(`writes a negative length as zero seconds in another interface language`, () => {
    expect(duration(-5, `ar`)).toBe(duration(0, `ar`))
    expect(duration(0, `ar`)).toBe(`0 ث`)
  })

  it(`puts known queue statuses first, then the rest`, () => {
    expect(queueCounts({ odd: 2, done: 1, blocked: 3 }, ENGLISH)).toBe(`3 blocked · 1 done · 2 odd`)
  })

  it(`writes each queue count in the interface language, with its count formatted`, () => {
    expect(queueCounts({ odd: 2, done: 1200 }, PSEUDO)).toBe(
      `${PSEUDO.t(`QueueCount.done`, { count: 1200 })} · ${
        PSEUDO.t(`QueueCount.other`, { count: 2, status: `odd` })
      }`,
    )
    expect(PSEUDO.t(`QueueCount.done`, { count: 1200 })).toContain(`1,200`)
  })

  it(`colours the spend bar danger only while a group is held, whatever the share`, () => {
    expect([spendTone(0), spendTone(1), spendTone(2)]).toEqual([`primary`, `danger`, `danger`])
  })

  it(`gives merged per $100 to one decimal`, () => {
    expect(perHundred(3, 60_000_000, ENGLISH)).toEqual({ value: `5.0`, sub: `3 issues for $60` })
    expect(perHundred(1, 50_000_000, ENGLISH).sub).toBe(`1 issue for $50`)
    expect(perHundred(0, 0, ENGLISH)).toEqual({ value: `–`, sub: `No merged issues yet` })
  })
})

describe(`EngineOverviewScreen in a browser`, () => {
  const window = new Window({ url: `http://app.localhost/` })
  // A link follows `navigate` only to an address of the page's own origin (`location`).
  const own = { document: globalThis.document, location: globalThis.location }
  beforeAll(() => {
    Object.assign(globalThis, { document: window.document, location: window.location })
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
        <EngineOverviewScreen
          overview={null}
          error="HTTP 500"
          onRetry={() => retries++}
          links={LINKS}
        />,
        root,
      )
    )
    expect(root.querySelector(`[data-e2e="engine-overview-error"]`)?.textContent).toContain(
      `Couldn't load Now. Check your connection, then try again.`,
    )
    const button = [...root.querySelectorAll(`button`)].find((b) => b.textContent === `Try again`)
    if (!button) throw new Error(`no Try again button`)
    await act(() => button.click())
    expect(retries).toBe(1)
    await act(() => render(null, root))
  })

  it(`opens a project's page from its name on the overview, without a page load`, async () => {
    const opened: string[] = []
    const root = document.createElement(`div`)
    document.body.append(root)
    const rows = [
      row({ project: `my repo`, title: `Merge it`, kind: `action` }),
      row({ project: `elsewhere`, title: `No page`, kind: `action` }),
      ...Array.from({ length: 6 }, (_, i) => row({ title: `Ask ${i}`, since: ago(400 - i) })),
    ]
    const data = overview({
      projects: [`my repo`, `seed`],
      waiting: { rows, checkedAt: ago(3), failures: [] },
    })
    await act(() =>
      render(
        <FormatContext.Provider value={formats}>
          <EngineOverviewScreen
            overview={data}
            error={null}
            onRetry={() => {}}
            links={LINKS}
            navigate={(href) => opened.push(href)}
          />
        </FormatContext.Provider>,
        root,
      )
    )
    const links = (label: string) =>
      [...root.querySelectorAll(`a`)].filter((a) => a.textContent === label)
    const nav = root.querySelector(`[data-e2e="engine-projects"]`)
    expect([...nav!.querySelectorAll(`a`)].map((a) => a.textContent)).toEqual([`my repo`, `seed`])
    expect([...nav!.querySelectorAll(`a`)].every((a) => a.classList.contains(`min-h-11`))).toBe(
      true,
    )
    for (const link of [...links(`my repo`), ...links(`seed`), ...links(`1 more on seed's page`)]) {
      await act(() => link.click())
    }
    expect(opened).toEqual([
      `/projects/my%20repo`,
      `/projects/my%20repo`,
      `/projects/seed`,
      `/projects/seed`,
      `/projects/seed`,
      `/projects/seed`,
    ])
    expect(links(`elsewhere`)).toHaveLength(0)
    await act(() => render(null, root))
  })

  it(`opens a project's page from its spend row, without a page load`, async () => {
    const opened: string[] = []
    const root = document.createElement(`div`)
    document.body.append(root)
    const data = overview({ projects: [`seed`], acrossProjects: ACROSS })
    await act(() =>
      render(
        <FormatContext.Provider value={formats}>
          <EngineOverviewScreen
            overview={data}
            error={null}
            onRetry={() => {}}
            links={LINKS}
            navigate={(href) => opened.push(href)}
          />
        </FormatContext.Provider>,
        root,
      )
    )
    const spend = root.querySelector(`[data-e2e="engine-spend"]`)
    const link = [...spend!.querySelectorAll(`a`)].find((a) => a.textContent === `seed`)
    if (!link) throw new Error(`no link to seed's page`)
    await act(() => link.click())
    expect(opened).toEqual([`/projects/seed`])
    await act(() => render(null, root))
  })
})
