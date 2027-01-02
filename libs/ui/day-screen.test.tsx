/**
 * Unit tests for `DayScreen` (`/days/:date`) in a happy-dom page: populated layout (spend and
 * daily limit, delta from yesterday, holds, billed cash vs API value, pending estimates, shared caps,
 * connected idle providers, projects with known and unknown remaining counts, finished runs with
 * status marks, links, costs, and durations), expand controls, limitUsd === 0 handling, empty,
 * loading, error, invalid date, offline copy, keyboard shortcuts, and title focus.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { type DailyDigestPage, type DailyDigestProject, Provider } from "@domain/engine"
import { DAY_TEXT, DayScreen, type DayScreenProps } from "./day-screen.tsx"

const runId = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, `0`)}`

function makeProjects(count: number, runsEach = 1): DailyDigestProject[] {
  return Array.from({ length: count }, (_, i) => ({
    project: `org/repo-${i + 1}`,
    closedCount: i + 1,
    remainingCount: i === 1 ? null : 5,
    runs: Array.from({ length: runsEach }, (_, r) => ({
      id: runId((i + 1) * 100 + r),
      issue: `org/repo-${i + 1}#${r + 1}`,
      title: r === 0 ? `Fix bug ${r + 1} in repo-${i + 1}` : null,
      status: r % 2 === 0 ? `done` : `failed`,
      provider: Provider.Claude,
      costMicros: r === 1 ? null : 1_250_000,
      costIsEstimate: r === 0,
      durationSec: r === 1 ? null : 300,
      startedAt: `2026-12-16T08:00:00Z`,
      endedAt: `2026-12-16T08:05:00Z`,
    })),
  }))
}

function makeDay(over: Partial<DailyDigestPage> = {}): DailyDigestPage {
  return {
    date: `2026-12-16`,
    windowStart: `2026-12-16T00:00:00Z`,
    windowEnd: `2026-12-17T00:00:00Z`,
    previousDate: `2026-12-15`,
    nextDate: `2026-12-17`,
    empty: false,
    spend: {
      spendMicros: 43_000_000,
      billedCashMicros: null,
      pendingEstimateCount: 2,
      pendingEstimateMicros: 3_500_000,
      limitUsd: 40,
      heldAt: `2026-12-16T16:40:00Z`,
      previousDaySpendMicros: 16_000_000,
    },
    providers: [
      {
        provider: Provider.Claude,
        connected: true,
        spendMicros: 43_000_000,
        billedCashMicros: 12_000_000,
        pendingEstimateCount: 2,
        pendingEstimateMicros: 3_500_000,
        runCount: 5,
        closedIssueCount: 3,
        sharedCapAccounts: [`work`, `personal`],
      },
      {
        provider: Provider.Codex,
        connected: true,
        spendMicros: 0,
        billedCashMicros: null,
        pendingEstimateCount: 0,
        pendingEstimateMicros: 0,
        runCount: 0,
        closedIssueCount: 0,
        sharedCapAccounts: [],
      },
    ],
    projects: makeProjects(2, 2),
    groups: [
      {
        id: `01900000-0000-7000-8000-000000000001`,
        name: `ledger`,
        spendMicros: 43_000_000,
        limitUsd: 40,
        heldAt: `2026-12-16T16:40:00Z`,
      },
    ],
    ...over,
  }
}

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

async function draw(screen: preact.JSX.Element): Promise<void> {
  root ??= document.body.appendChild(document.createElement(`div`))
  await act(() =>
    render(<FormatContext.Provider value={formats}>{screen}</FormatContext.Provider>, root!)
  )
}

const dayProps = (
  over: Partial<DayScreenProps> = {},
  navigated: string[] = [],
): DayScreenProps => ({
  date: `2026-12-16`,
  day: makeDay(),
  error: null,
  onRetry: () => {},
  dayHref: (d) => `/days/${d}`,
  runHref: (id) => `/runs/${id}`,
  navigate: (href) => void navigated.push(href),
  ...over,
})

const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const all = (e2e: string) => [...document.querySelectorAll(`[data-e2e="${e2e}"]`)]

async function press(key: string, code: string) {
  await act(() => {
    document.body.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

async function click(el: Element | null | undefined) {
  expect(el).not.toBeNull()
  await act(() => {
    ;(el as HTMLElement).click()
  })
}

describe(`DayScreen`, () => {
  it(`renders a populated day with spend, holds, estimates, providers, projects, and runs`, async () => {
    await draw(<DayScreen {...dayProps()} />)

    // Title uses formatted calendar day in UTC and receives focus.
    const title = one(`day-title`)
    expect(title?.tagName).toBe(`H1`)
    expect(title?.textContent).toContain(`2026`)
    expect(title?.textContent).toContain(`December`)
    expect(document.activeElement).toBe(title)

    // Spend widget keeps API value apart from unknown billed cash, shows delta, pending estimates, hold, shared caps.
    const spend = one(`day-spend`)
    expect(spend?.textContent).toContain(`$43`)
    expect(spend?.textContent).toContain(`$40`)
    expect(one(`day-billed-cash`)?.textContent).toContain(`unknown`)
    expect(one(`day-pending-estimates`)?.textContent).toContain(`2 pending estimates`)
    expect(one(`day-spend-delta`)?.textContent).toContain(`$27`)
    expect(one(`day-spend-delta`)?.textContent).toContain(`more than yesterday`)
    expect(one(`day-held`)?.textContent?.replace(/[\u2066-\u2069]/g, ``)).toContain(
      `ledger group held from 16:40`,
    )
    expect(one(`day-shared-caps`)?.textContent).toContain(`work, personal`)

    // Providers: Claude shows runs/closed/billed cash/shared caps; connected idle Codex shows $0 and idle line.
    const claude = one(`day-provider-${Provider.Claude}`)
    expect(claude?.textContent).toContain(`Claude Code`)
    expect(claude?.textContent).toContain(`5 runs · 3 issues closed`)
    expect(claude?.textContent).toContain(`Billed cash:`)
    expect(claude?.textContent).toContain(`$12`)

    const codex = one(`day-provider-${Provider.Codex}`)
    expect(codex?.textContent).toContain(`Codex`)
    expect(codex?.textContent).toContain(`$0`)
    expect(codex?.textContent).toContain(DAY_TEXT.idleConnected)

    // Projects: known remaining vs explicit unknown (never claiming 0 remaining or drawing a fake 0% bar).
    const projectRows = all(`day-project-row`)
    expect(projectRows).toHaveLength(2)
    expect(projectRows[0].textContent?.replace(/[\u2066-\u2069]/g, ``)).toContain(
      `1 closed, 5 still open`,
    )
    expect(projectRows[0].querySelector(`[role="progressbar"]`)).not.toBeNull()
    expect(projectRows[1].textContent?.replace(/[\u2066-\u2069]/g, ``)).toContain(
      `2 closed, open count unknown`,
    )
    expect(projectRows[1].textContent).not.toContain(`0 still open`)
    expect(projectRows[1].querySelector(`[role="progressbar"]`)).toBeNull()

    // Finished runs: grouped by project, linked to /runs/:id, estimate marker and unknown cost/duration.
    const runLinks = all(`day-run-link`)
    expect(runLinks).toHaveLength(4)
    expect(runLinks[0].getAttribute(`href`)).toBe(`/runs/${runId(100)}`)
    const runRows = all(`day-run-row`)
    const row0Text = (runRows[0].textContent ?? ``).replace(/[\u2066-\u2069]/g, ``)
    expect(row0Text).toContain(`$1.25 (est.)`)
    expect(row0Text).toContain(`5 min`)
    expect(runRows[1].textContent).toContain(`unknown · unknown`)
    expect(runRows[1].textContent).toContain(`org/repo-1#2`)
  })

  it(`handles limitUsd <= 0 without showing "of $0"`, async () => {
    const day = makeDay({ spend: { ...makeDay().spend, limitUsd: 0 } })
    await draw(<DayScreen {...dayProps({ day })} />)
    const spend = one(`day-spend`)
    expect(spend?.textContent).toContain(DAY_TEXT.noLimitSet)
    expect(spend?.textContent).not.toContain(`of $0`)
  })

  it(`shows top 6 projects and 3 runs per project, expands on click, and moves focus to revealed items`, async () => {
    const day = makeDay({ projects: makeProjects(8, 5) })
    await draw(<DayScreen {...dayProps({ day })} />)

    expect(all(`day-project-row`)).toHaveLength(6)
    expect(one(`day-projects-more`)?.textContent).toContain(`Show 2 more projects`)
    await click(one(`day-projects-more`))
    const expandedProjects = all(`day-project-row`)
    expect(expandedProjects).toHaveLength(8)
    expect(document.activeElement).toBe(expandedProjects[6])

    expect(all(`day-runs-group`)).toHaveLength(6)
    expect(one(`day-runs-more-projects`)?.textContent).toContain(`Show runs of 2 more projects`)

    const firstGroup = all(`day-runs-group`)[0]
    expect(firstGroup.querySelectorAll(`[data-e2e="day-run-row"]`)).toHaveLength(3)
    const moreRuns = firstGroup.querySelector(`[data-e2e="day-runs-more"]`)
    expect(moreRuns?.textContent).toContain(`Show all 5 runs`)
    await click(moreRuns)
    const expandedRunLinks = firstGroup.querySelectorAll(`[data-e2e="day-run-link"]`)
    expect(expandedRunLinks).toHaveLength(5)
    expect(document.activeElement).toBe(expandedRunLinks[3])

    await click(one(`day-runs-more-projects`))
    const expandedGroups = all(`day-runs-group`)
    expect(expandedGroups).toHaveLength(8)
    expect(document.activeElement).toBe(
      expandedGroups[6].querySelector(`[data-e2e="day-run-link"]`),
    )
  })

  it(`renders empty state with PrevNext preserved, shows error above it, and collapses top row when no providers`, async () => {
    const day = makeDay({ empty: true, projects: [], providers: [] })
    await draw(<DayScreen {...dayProps({ day, error: `down` })} />)
    expect(one(`day-error`)).not.toBeNull()
    expect(one(`day-empty`)?.textContent).toContain(`Nothing ran on`)
    expect(one(`prev-next`)).not.toBeNull()

    const noProviders = makeDay({ providers: [] })
    await draw(<DayScreen {...dayProps({ day: noProviders })} />)
    expect(one(`day-top-row`)?.className).not.toContain(`lg:grid-cols-2`)
    expect(one(`day-run-row`)?.className).toContain(`items-start`)
  })

  it(`renders active group scope, dir="ltr" on English blocks, and isolates interpolated labels`, async () => {
    await draw(
      <DayScreen
        {...dayProps({
          scope: { group: `ledger`, allGroups: { pressed: false, onToggle: () => {} } },
        })}
      />,
    )
    expect(one(`dashboard-groups`)?.textContent).toContain(`ledger`)
    expect(one(`day-spend`)?.closest(`[dir="ltr"]`)).not.toBeNull()
    expect(one(`day-projects`)?.closest(`[dir="ltr"]`)).not.toBeNull()
    expect(one(`day-runs`)?.closest(`[dir="ltr"]`)).not.toBeNull()
    expect(one(`day-held`)?.textContent).toContain(`\u2068ledger\u2069`)
    expect(one(`day-runs-group`)?.querySelector(`h3 bdi`)?.textContent).toBe(`org/repo-1`)
  })

  it(`renders loading, error with retry, invalid date without duplicate heading, and offline copy`, async () => {
    await draw(<DayScreen {...dayProps({ day: null, error: null })} />)
    expect(one(`day-loading`)).not.toBeNull()

    let retried = 0
    await draw(
      <DayScreen {...dayProps({ day: null, error: `down`, onRetry: () => void retried++ })} />,
    )
    expect(one(`day-error`)).not.toBeNull()
    await click(one(`day-error`)?.querySelector(`button`))
    expect(retried).toBe(1)

    await draw(<DayScreen {...dayProps({ date: `2026-02-30`, day: null, invalidDate: true })} />)
    expect(one(`day-invalid`)?.tagName).toBe(`P`)
    expect(one(`day-invalid`)?.textContent).toContain(`2026-02-30`)
    expect(one(`day-title`)?.textContent).toBe(DAY_TEXT.invalidTitle)
    expect(document.querySelectorAll(`h2`)).toHaveLength(0)

    await draw(<DayScreen {...dayProps({ readAt: `2026-12-16T12:00:00Z` })} />)
    expect(one(`day-copy`)).not.toBeNull()
  })

  it(`navigates with [ and ] only when singleKeys is enabled`, async () => {
    const navigated: string[] = []
    await draw(<DayScreen {...dayProps({ singleKeys: true }, navigated)} />)
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(navigated).toEqual([`/days/2026-12-15`, `/days/2026-12-17`])

    const disabled: string[] = []
    await draw(<DayScreen {...dayProps({ singleKeys: false }, disabled)} />)
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(disabled).toEqual([])
  })

  it(`uses SPA navigate on plain PrevNext clicks`, async () => {
    const navigated: string[] = []
    await draw(<DayScreen {...dayProps({}, navigated)} />)
    await click(one(`prev-next`)?.querySelector(`a[rel="prev"]`))
    await click(one(`prev-next`)?.querySelector(`a[rel="next"]`))
    expect(navigated).toEqual([`/days/2026-12-15`, `/days/2026-12-17`])
  })
})
