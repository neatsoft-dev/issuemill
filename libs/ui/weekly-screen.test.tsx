/**
 * The weekly messages' pages, `WeeklyListScreen` and `WeeklyScreen`, in a happy-dom page: the rows
 * and their counts, what each idea says in every state, the three buttons and where they leave the
 * focus, what shipped, the empty, loading, error and not-found states, and the keys.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { WeeklyIdea, WeeklyMessagePage, WeeklyMessageRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  WEEKLY_TEXT,
  type WeeklyIdeaState,
  WeeklyListScreen,
  type WeeklyListScreenProps,
  WeeklyScreen,
  type WeeklyScreenProps,
} from "./weekly-screen.tsx"

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, `0`)}`
const row = (n: number, over: Partial<WeeklyMessageRow> = {}): WeeklyMessageRow => ({
  id: id(n),
  weekStart: `2026-12-21`,
  weekEnd: `2026-12-27`,
  shippedCount: 1234,
  ideaCount: 3,
  openCount: 2,
  ...over,
})
const idea = (over: Partial<WeeklyIdea> = {}): WeeklyIdea => ({
  id: id(100),
  position: 0,
  issue: `spy4x/seed#7`,
  project: `seed`,
  title: `Add a dark theme`,
  excerpt: `People read at night.`,
  url: `https://github.com/spy4x/seed/issues/7`,
  priority: `p4-low`,
  decision: null,
  decidedAt: null,
  skipUntil: null,
  syncStatus: null,
  syncAction: null,
  syncError: null,
  syncedAt: null,
  ...over,
})
const page = (over: Partial<WeeklyMessagePage> = {}): WeeklyMessagePage => ({
  ...row(2),
  shipped: [
    {
      project: `seed`,
      features: [{
        issue: `spy4x/seed#1`,
        title: `Export notes`,
        url: `https://github.com/spy4x/seed/issues/1`,
      }],
      otherCount: 3,
    },
    { project: `shop`, features: [], otherCount: 1 },
  ],
  checkTimes: [],
  ideas: [idea()],
  previousId: id(3),
  previousWeekStart: `2026-12-14`,
  nextId: id(1),
  nextWeekStart: `2026-12-28`,
  ...over,
})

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

// A zone west of Greenwich: a calendar day read as an instant there would show the day before.
const formats = createFormatters({ locale: `en-GB`, timeZone: `America/Los_Angeles` })

async function draw(screen: preact.JSX.Element): Promise<void> {
  root ??= document.body.appendChild(document.createElement(`div`))
  await act(() =>
    render(<FormatContext.Provider value={formats}>{screen}</FormatContext.Provider>, root!)
  )
}

const listProps = (over: Partial<WeeklyListScreenProps> = {}): WeeklyListScreenProps => ({
  messages: [row(1)],
  next: null,
  error: null,
  onRetry: () => {},
  more: `idle`,
  onMore: () => {},
  messageHref: (message) => `/weekly/${message}`,
  ...over,
})

const pageProps = (over: Partial<WeeklyScreenProps> = {}): WeeklyScreenProps => ({
  message: page(),
  error: null,
  missing: null,
  onRetry: () => {},
  listHref: `/weekly`,
  messageHref: (message) => `/weekly/${message}`,
  acting: new Map(),
  onAct: () => {},
  ...over,
})

const all = (e2e: string) => [...document.querySelectorAll<HTMLElement>(`[data-e2e="${e2e}"]`)]
const one = (e2e: string) => all(e2e)[0]
const text = (e2e: string) => all(e2e).map((node) => node.textContent)
// Strings, never nodes: a failed match on a happy-dom node prints the whole page.
const focused = () => document.activeElement?.getAttribute(`data-e2e`) ?? null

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

describe(`the list of weekly messages`, () => {
  it(`shows each week's days, what shipped and the ideas left to answer`, async () => {
    await draw(
      <WeeklyListScreen
        {...listProps({
          messages: [
            row(1),
            row(2, { shippedCount: 0, openCount: 1 }),
            row(3, { openCount: 0 }),
            row(4, { ideaCount: 0, openCount: 0 }),
          ],
        })}
      />,
    )
    expect(one(`page-title`)?.textContent).toBe(`Weekly messages`)
    expect(one(`weekly-list-row-link`)?.textContent).toBe(`21 Dec – 27 Dec 2026`)
    expect(one(`weekly-list-row-link`)?.getAttribute(`href`)).toBe(`/weekly/${id(1)}`)
    expect(text(`weekly-list-row-meta`)).toEqual([
      `1,234 shipped · 2 ideas to answer`,
      `Nothing shipped · 1 idea to answer`,
      `1,234 shipped · All ideas answered`,
      `1,234 shipped · No ideas`,
    ])
  })

  it(`opens the row under the cursor with j and Enter`, async () => {
    const opened: string[] = []
    await draw(
      <WeeklyListScreen
        {...listProps({ messages: [row(1), row(2)], navigate: (href) => void opened.push(href) })}
      />,
    )
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    expect(opened).toEqual([`/weekly/${id(2)}`])
  })

  it(`reads the next page on Show more and focuses its first row`, async () => {
    let asked = 0
    const more = { next: id(1), onMore: () => void asked++ }
    await draw(<WeeklyListScreen {...listProps(more)} />)
    await act(() => one(`weekly-list-more`)!.click())
    expect(asked).toBe(1)
    await draw(<WeeklyListScreen {...listProps({ messages: [row(1), row(2)] })} />)
    expect(document.activeElement?.getAttribute(`href`)).toBe(`/weekly/${id(2)}`)
    await draw(<WeeklyListScreen {...listProps({ ...more, more: `failed` })} />)
    expect(one(`weekly-list-more-error`)?.textContent).toContain(WEEKLY_TEXT.moreError)
  })

  it(`says when there is none, when it loads, and when the read failed`, async () => {
    await draw(<WeeklyListScreen {...listProps({ messages: [] })} />)
    expect(one(`weekly-list-empty`)?.textContent).toContain(WEEKLY_TEXT.emptyTitle)
    await draw(<WeeklyListScreen {...listProps({ messages: null })} />)
    expect(one(`weekly-list-loading`)?.getAttribute(`aria-label`)).toBe(WEEKLY_TEXT.loading)

    let retried = 0
    const onRetry = () => void retried++
    await draw(<WeeklyListScreen {...listProps({ messages: null, error: `down`, onRetry })} />)
    expect(all(`weekly-list-loading`).length).toBe(0)
    expect(one(`weekly-list-error`)?.textContent).toContain(WEEKLY_TEXT.error)
    await act(() => one(`weekly-list-error`)!.querySelector(`button`)!.click())
    expect(retried).toBe(1)
  })
})

describe(`a weekly message's page`, () => {
  it(`names the week, focuses the title, and shows the ideas before what shipped`, async () => {
    await draw(<WeeklyScreen {...pageProps()} />)
    expect(one(`weekly-title`)?.textContent).toBe(`Week of 21 Dec – 27 Dec 2026`)
    expect(document.activeElement?.tagName).toBe(`H1`)
    const sections = document.querySelectorAll(
      `[data-e2e="weekly-ideas"],[data-e2e="weekly-shipped"]`,
    )
    expect([...sections].map((node) => node.getAttribute(`data-e2e`))).toEqual([
      `weekly-ideas`,
      `weekly-shipped`,
    ])
  })

  it(`links each shipped feature to its issue and counts the other merged issues`, async () => {
    await draw(<WeeklyScreen {...pageProps()} />)
    const link = one(`weekly-feature-title`)
    expect([link?.textContent, link?.getAttribute(`href`)]).toEqual([
      `Export notes`,
      `https://github.com/spy4x/seed/issues/1`,
    ])
    expect(text(`weekly-other`)).toEqual([`3 others merged`, `1 fix or chore merged`])
  })

  it(`shows an idea's title and excerpt as text, and links only its issue on GitHub`, async () => {
    const bad = `<img src=x onerror=alert(1)>`
    await draw(
      <WeeklyScreen
        {...pageProps({
          message: page({
            ideas: [
              idea({ title: bad, excerpt: bad, url: `javascript:alert(1)` }),
              idea({ id: id(101), issue: `no issue`, url: `javascript:alert(1)` }),
            ],
          }),
        })}
      />,
    )
    expect(text(`weekly-idea-title`)[0]).toBe(bad)
    expect(one(`weekly-idea-excerpt`)?.textContent).toBe(bad)
    expect(document.querySelectorAll(`img`).length).toBe(0)
    expect(all(`weekly-idea-title`).map((node) => node.getAttribute(`href`))).toEqual([
      `https://github.com/spy4x/seed/issues/7`,
      null,
    ])
  })

  it(`offers Approve and Skip on an open idea, and Undo on an answered one, each naming the idea`, async () => {
    const acts: unknown[] = []
    const onAct = (...call: unknown[]) => void acts.push(call)
    await draw(<WeeklyScreen {...pageProps({ onAct })} />)
    expect(one(`weekly-approve`)?.getAttribute(`aria-label`)).toBe(`Approve: Add a dark theme`)
    expect(one(`weekly-skip`)?.getAttribute(`aria-label`)).toBe(`Skip: Add a dark theme`)
    expect(all(`weekly-undo`).length).toBe(0)
    await act(() => one(`weekly-approve`)!.click())
    await act(() => one(`weekly-skip`)!.click())

    const answered = page({ ideas: [idea({ decision: `approve`, syncStatus: `pending` })] })
    await draw(<WeeklyScreen {...pageProps({ onAct, message: answered })} />)
    expect(all(`weekly-approve`).length + all(`weekly-skip`).length).toBe(0)
    expect(one(`weekly-undo`)?.getAttribute(`aria-label`)).toBe(
      `Undo approval: Add a dark theme`,
    )
    await act(() => one(`weekly-undo`)!.click())
    expect(acts).toEqual([[id(100), `approve`], [id(100), `skip`], [id(100), `undo`]])
  })

  it(`shows no button to a person who may only read`, async () => {
    await draw(<WeeklyScreen {...pageProps({ onAct: undefined })} />)
    expect(one(`weekly-idea`)?.querySelectorAll(`button`).length).toBe(0)
  })

  it(`moves the focus to Undo after an answer, and back to Approve after Undo`, async () => {
    await draw(<WeeklyScreen {...pageProps()} />)
    one(`weekly-skip`)!.focus()
    await act(() => one(`weekly-skip`)!.click())
    const skipped = page({ ideas: [idea({ decision: `skip` })] })
    await draw(<WeeklyScreen {...pageProps({ message: skipped })} />)
    expect(focused()).toBe(`weekly-undo`)
    await act(() => one(`weekly-undo`)!.click())
    await draw(<WeeklyScreen {...pageProps()} />)
    expect(focused()).toBe(`weekly-approve`)
  })

  it(`leaves the focus alone when an idea is answered elsewhere`, async () => {
    await draw(<WeeklyScreen {...pageProps()} />)
    const before = document.activeElement?.tagName
    const skipped = page({ ideas: [idea({ decision: `skip` })] })
    await draw(<WeeklyScreen {...pageProps({ message: skipped })} />)
    expect([before, document.activeElement?.tagName]).toEqual([`H1`, `H1`])
  })

  it(`keeps the pressed button focused and ignores every other press while it saves`, async () => {
    const acts: unknown[] = []
    const props = pageProps({ onAct: (...call) => void acts.push(call) })
    await draw(<WeeklyScreen {...props} />)
    one(`weekly-approve`)!.focus()
    const acting = new Map<string, WeeklyIdeaState>([
      [id(100), { pending: `approve`, error: null }],
    ])
    await draw(<WeeklyScreen {...props} acting={acting} />)
    expect(one(`weekly-approve`)?.textContent).toContain(WEEKLY_TEXT.approving)
    expect(focused()).toBe(`weekly-approve`)
    await act(() => one(`weekly-approve`)!.click())
    await act(() => one(`weekly-skip`)!.click())
    expect(acts).toEqual([])
  })

  it(`says where each idea stands with GitHub`, async () => {
    const failed = { syncStatus: `failed`, syncError: `HTTP 403 <b>` } as const
    const cases: [Partial<WeeklyIdea>, string][] = [
      [{}, ``],
      [{ decision: `approve`, syncStatus: `pending` }, WEEKLY_TEXT.approvedWaiting],
      [{ decision: `approve`, syncStatus: `applied` }, WEEKLY_TEXT.approved],
      [{ decision: `skip`, skipUntil: `2027-03-27T12:00:00.000Z` }, `Skipped until 27 Mar 2027.`],
      [{ syncStatus: `pending`, syncAction: `undo_approve` }, WEEKLY_TEXT.undoWaiting],
      [{ syncStatus: `applied`, syncAction: `undo_approve` }, ``],
      [
        { ...failed, syncAction: `approve` },
        `${WEEKLY_TEXT.approveFailed}Reason: HTTP 403 <b>`,
      ],
      [
        { ...failed, syncAction: `undo_approve` },
        `${WEEKLY_TEXT.undoFailed}Reason: HTTP 403 <b>`,
      ],
    ]
    for (const [over, status] of cases) {
      await draw(<WeeklyScreen {...pageProps({ message: page({ ideas: [idea(over)] }) })} />)
      expect(one(`weekly-idea-status`)?.textContent, JSON.stringify(over)).toBe(status)
      expect(one(`weekly-idea-status`)?.getAttribute(`role`)).toBe(`status`)
    }
  })

  it(`offers the Undo again when GitHub refused it, and Approve again when it refused that`, async () => {
    const failed = (syncAction: `approve` | `undo_approve`) =>
      page({ ideas: [idea({ syncStatus: `failed`, syncError: `no`, syncAction })] })
    await draw(<WeeklyScreen {...pageProps({ message: failed(`undo_approve`) })} />)
    expect(one(`weekly-undo`)?.textContent).toBe(WEEKLY_TEXT.retryUndo)
    await draw(<WeeklyScreen {...pageProps({ message: failed(`approve`) })} />)
    expect(all(`weekly-undo`).length).toBe(0)
    expect(all(`weekly-approve`).length).toBe(1)
  })

  it(`shows why an answer was not saved, as an alert under its idea`, async () => {
    const acting = new Map<string, WeeklyIdeaState>([
      [id(100), { pending: null, error: `Undo it first.` }],
    ])
    await draw(<WeeklyScreen {...pageProps({ acting })} />)
    const alert = one(`weekly-idea`)?.querySelector(`[role="alert"]`)
    expect(alert?.textContent).toBe(`Undo it first.`)
  })

  it(`says so when a week has no ideas or nothing shipped`, async () => {
    await draw(<WeeklyScreen {...pageProps({ message: page({ ideas: [], shipped: [] }) })} />)
    expect(one(`weekly-no-ideas`)?.textContent).toContain(WEEKLY_TEXT.noIdeas)
    expect(one(`weekly-nothing-shipped`)?.textContent).toContain(WEEKLY_TEXT.nothingShipped)
  })

  it(`links the weeks beside it by name and opens them with [ and ]`, async () => {
    const opened: string[] = []
    const navigate = (href: string) => void opened.push(href)
    await draw(<WeeklyScreen {...pageProps({ navigate })} />)
    expect(one(`weekly-older`)?.getAttribute(`aria-label`)).toBe(`Older week, 14 Dec 2026`)
    expect(one(`weekly-newer`)?.getAttribute(`aria-label`)).toBe(`Newer week, 28 Dec 2026`)
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(opened).toEqual([`/weekly/${id(3)}`, `/weekly/${id(1)}`])
  })

  it(`omits the Check times section when a legacy message has no check times`, async () => {
    await draw(<WeeklyScreen {...pageProps({ message: page({ checkTimes: [] }) })} />)
    expect(all(`weekly-check-times`)).toHaveLength(0)
  })

  it(`orders check times with slower and unmeasured rows first, formats durations, and escapes untrusted text`, async () => {
    const xss = `<img src=x onerror=alert(1)>`
    await draw(
      <WeeklyScreen
        {...pageProps({
          message: page({
            checkTimes: [
              {
                project: `zebra`,
                status: `no_runs`,
                runCount: 0,
                medianMs: null,
                p90Ms: null,
                waitMs: null,
                baselineMedianMs: null,
                deltaMs: null,
                deltaPct: null,
                slower: false,
                grewMost: null,
              },
              {
                project: `alpha`,
                status: `ok`,
                runCount: 6,
                medianMs: 480_000,
                p90Ms: 600_000,
                waitMs: 1_500,
                baselineMedianMs: null,
                deltaMs: null,
                deltaPct: null,
                slower: false,
                grewMost: null,
              },
              {
                project: `beta`,
                status: `ok`,
                runCount: 8,
                medianMs: 540_000,
                p90Ms: 720_000,
                waitMs: 0,
                baselineMedianMs: 360_000,
                deltaMs: 180_000,
                deltaPct: 50,
                slower: true,
                grewMost: { job: xss, deltaMs: 90_000 },
              },
              {
                project: `gamma`,
                status: `ok`,
                runCount: 8,
                medianMs: 600_000,
                p90Ms: 780_000,
                waitMs: 30_000,
                baselineMedianMs: 360_000,
                deltaMs: 240_000,
                deltaPct: 67,
                slower: true,
                grewMost: { job: `unit`, deltaMs: 4_000 },
              },
              {
                project: `broken`,
                status: `not_measured`,
                runCount: 0,
                medianMs: null,
                p90Ms: null,
                waitMs: null,
                baselineMedianMs: null,
                deltaMs: null,
                deltaPct: null,
                slower: false,
                grewMost: null,
                error: xss,
              },
            ],
          }),
        })}
      />,
    )

    const sections = document.querySelectorAll(
      `[data-e2e="weekly-ideas"],[data-e2e="weekly-check-times"],[data-e2e="weekly-shipped"]`,
    )
    expect([...sections].map((node) => node.getAttribute(`data-e2e`))).toEqual([
      `weekly-ideas`,
      `weekly-check-times`,
      `weekly-shipped`,
    ])
    expect(text(`weekly-check-project`)).toEqual([`gamma`, `beta`, `broken`, `alpha`, `zebra`])
    expect(text(`weekly-check-median`)).toEqual([`10.0\u00a0min`, `9.0\u00a0min`, `8.0\u00a0min`])
    expect(text(`weekly-check-wait`)).toEqual([`0.5\u00a0min`, `0.0\u00a0min`, `<0.1\u00a0min`])
    expect(text(`weekly-check-change`)).toEqual([
      `+4.0\u00a0min (+67%)`,
      `+3.0\u00a0min (+50%)`,
      `No baseline`,
    ])
    // beta has >= 0.1 min growth (escaped text); gamma has < 0.1 min so omitted.
    expect(text(`weekly-check-job`)).toEqual([xss])
    expect(one(`weekly-check-reason`)?.textContent).toBe(`Reason: ${xss}`)
    expect(document.querySelectorAll(`img`)).toHaveLength(0)
  })

  it(`shows its loading, error, not-found and saved-copy states`, async () => {
    await draw(<WeeklyScreen {...pageProps({ message: null })} />)
    expect(one(`weekly-loading`)?.getAttribute(`role`)).toBe(`status`)
    await draw(<WeeklyScreen {...pageProps({ message: null, error: `down` })} />)
    expect(one(`weekly-error`)?.textContent).toContain(WEEKLY_TEXT.errorOne)
    await draw(<WeeklyScreen {...pageProps({ message: null, missing: `abc` })} />)
    expect(one(`weekly-title`)?.textContent).toBe(WEEKLY_TEXT.missingTitle)
    expect(one(`weekly-missing`)?.textContent).toContain(`"abc"`)
    await draw(<WeeklyScreen {...pageProps({ readAt: `2026-12-28T12:00:00.000Z` })} />)
    expect(all(`weekly-copy`).length).toBe(1)
  })
})
