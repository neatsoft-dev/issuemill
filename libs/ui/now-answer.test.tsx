/**
 * Now's hand-over to the decision dock in a happy-dom page: Answer next and a click or Enter on a
 * "Needs you" row call back for the dock, no modal opens, and the rows say what they were
 * answered with.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { EngineOverview, WaitingAnswer, WaitingRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { NowScreen, type NowScreenProps } from "./now-screen.tsx"
import { savedTitle } from "./now-text.ts"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { ENGLISH } from "./i18n-testing.ts"

/** The English of an `i18n/app` key, as the screens show it without a language set. */
const en = (key: string) => ENGLISH.t(key)

const NOW = `2026-11-12T10:00:00.000Z`
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()
const askId = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, `0`)}`

const ask = (n: number, over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `ringmaster`,
  kind: `decision`,
  title: `Question ${n}?`,
  url: null,
  issue: `acme/ringmaster#${190 + n}`,
  runId: null,
  reason: ``,
  options: [
    { label: `Ship today`, detail: `CI is green` },
    { label: `Wait a week`, detail: `` },
  ],
  context: `One flaky test`,
  since: ago(200 - n),
  ask: true,
  pushedAt: null,
  askId: askId(n),
  answer: null,
  ...over,
})

const answer = (over: Partial<WaitingAnswer> = {}): WaitingAnswer => ({
  id: askId(99),
  kind: `answer`,
  option: `Ship today`,
  note: null,
  at: `2026-11-12T09:32:00.000Z`,
  ...over,
})

function overview(rows: WaitingRow[]): EngineOverview {
  return {
    now: NOW,
    project: null,
    repo: null,
    projects: [`ringmaster`],
    empty: false,
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 1_000_000,
      limitsUsd: 200,
      held: [],
      runs: [],
      stalls: [],
      lastImport: ago(5),
    },
    todayMicros: 1_000_000,
    kpis: {
      merged7: 0,
      cost7Micros: 0,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 0,
      runningNow: 0,
      failed7: 0,
    },
    daily: { days: [], kinds: {} },
    runs: [],
    running: [],
    anyLeadLimit: true,
    leadLimit: null,
    spend7Micros: null,
    account: null,
    review: null,
    waiting: { rows, checkedAt: ago(3), failures: [] },
    queue: { counts: {}, open: [] },
    acrossProjects: null,
  }
}

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  ResizeObserver: globalThis.ResizeObserver,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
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

/** What the screen handed to the dock: `null` for Answer next, else the row's title. */
type Handed = (string | null)[]

/** Renders Now over `rows`; a second call re-renders the same root, as a new read would. */
async function mount(rows: WaitingRow[], props: Partial<NowScreenProps> = {}): Promise<Handed> {
  const handed: Handed = []
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={ENGLISH}>
        <FormatContext.Provider value={formats}>
          <NowScreen
            overview={overview(rows)}
            failure={null}
            onRetry={() => {}}
            online
            connection="open"
            runHref={(id) => `/runs/${id}`}
            onOpenUrl={() => {}}
            onAnswerNext={() => handed.push(null)}
            onOpenRow={(row) => handed.push(row.title)}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  return handed
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e="${e2e}"]`)
const all = (e2e: string) => [...document.querySelectorAll<HTMLElement>(`[data-e2e="${e2e}"]`)]

/** Presses a key on `target`, as a keyboard with `code` under it would. */
async function press(key: string, code: string, target?: Element) {
  await act(() => {
    ;(target ?? document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

describe(`Now's Answer next`, () => {
  it(`hands over to the dock with the button and with a, and opens no modal`, async () => {
    const handed = await mount([ask(1, { answer: answer() }), ask(2), ask(3)])
    expect(one(`now-answer-next`)?.textContent).toContain(en(`Now.answerNext`))
    await act(() => one(`now-answer-next`)!.click())
    await press(`a`, `KeyA`, document.body)
    expect(handed).toEqual([null, null])
    expect(one(`now-answer-panel`)).toBeNull()
    expect(document.querySelector(`dialog`)).toBeNull()
  })

  it(`is not drawn, and a does nothing, while no row waits`, async () => {
    const handed = await mount([ask(1, { answer: answer() })])
    expect(one(`now-answer-next`)).toBeNull()
    await press(`a`, `KeyA`, document.body)
    expect(handed).toEqual([])
  })

  it(`leaves a unbound while single-key shortcuts are off, and the button still works`, async () => {
    const handed = await mount([ask(1)], { singleKeys: false })
    await press(`a`, `KeyA`, document.body)
    expect(handed).toEqual([])
    await act(() => one(`now-answer-next`)!.click())
    expect(handed).toEqual([null])
  })
})

describe(`Now's unanswered rows`, () => {
  it(`hand their row to the dock on Enter and on a click`, async () => {
    const handed = await mount([ask(1), ask(2)])
    await press(`j`, `KeyJ`, document.body)
    await press(`j`, `KeyJ`, document.body)
    await press(`Enter`, `Enter`, document.body)
    await act(() => all(`now-needs-row`)[0].querySelector(`button`)!.click())
    expect(handed).toEqual([`Question 2?`, `Question 1?`])
  })

  it(`do not hand an answered row over`, async () => {
    const handed = await mount([ask(1, { answer: answer() })])
    expect(all(`now-needs-row`)[0].querySelector(`button`)).toBeNull()
    expect(handed).toEqual([])
  })
})

describe(`Now's answered rows`, () => {
  it(`titles the section Answered when every row is answered, and counts only the unanswered`, async () => {
    await mount([ask(1, { answer: answer() }), ask(2, { answer: answer({ kind: `done` }) })])
    const title = () => one(`now-needs-you`)?.querySelector(`h2`)?.textContent
    expect(title()).toBe(en(`AnswerPanel.answeredTitle`))
    await mount([ask(1, { answer: answer() }), ask(2)])
    expect(title()).toBe(`Needs you · 1`)
    // The answered row sorts after the one that waits.
    expect(all(`now-needs-row`).map((row) => row.textContent?.includes(`Answered:`)))
      .toEqual([false, true])
  })

  it(`says an own answer to a decision is the owner's own`, async () => {
    await mount([ask(1, { answer: answer({ option: null, note: `Later` }) })])
    expect(one(`now-needs-row`)?.textContent).toContain(`Answered: Own answer · 09:32`)
  })

  it(`says a question answered with text was saved, and shows the text, cut to one line`, async () => {
    const typed = answer({ kind: `done`, option: null, note: `Use Postgres` })
    expect(savedTitle(`question`, typed, ENGLISH)).toBe(`Answer saved.`)
    expect(savedTitle(`manual`, answer({ kind: `done`, option: null }), ENGLISH))
      .toBe(`Marked done.`)
    const long = `Use Postgres 18, since uuidv7() is built in there\nand more`
    await mount([
      ask(1, { kind: `question`, options: [], answer: typed }),
      ask(2, { kind: `question`, options: [], answer: { ...typed, note: long } }),
      ask(3, { kind: `manual`, options: [], answer: { ...typed, note: `Rotated` } }),
    ])
    expect(all(`now-needs-row`).map((row) => row.textContent?.match(/Answered: [^·]*·/)?.[0]))
      .toEqual([
        `Answered: Use Postgres ·`,
        `Answered: Use Postgres 18, since uuidv7() is built… ·`,
        `Answered: Done ·`,
      ])
  })
})
