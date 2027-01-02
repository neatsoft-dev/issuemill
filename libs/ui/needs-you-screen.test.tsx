import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ENGLISH } from "./shell/i18n-testing.ts"
import { type EngineOverview, waitingKey, type WaitingRow } from "@domain/engine"
import {
  NeedsYouScreen,
  type NeedsYouScreenProps,
  splitFirstSentence,
} from "./needs-you-screen.tsx"

const FORMAT = createFormatters({ locale: `en-US`, timeZone: `UTC` })
const NOW = `2026-11-12T10:00:00.000Z`

const window = new Window({ url: `http://app.localhost/needs-you` })
const NAMES = [`window`, `document`, `location`, `history`, `ResizeObserver`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
let root: HTMLElement | null = null

beforeAll(() => {
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    ResizeObserver: window.ResizeObserver,
  })
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

const makeRow = (n: number, over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title: `Decision ${n}?`,
  url: null,
  issue: `spy4x/seed#${n}`,
  runId: null,
  reason: ``,
  options: [{ label: `Option A`, detail: `` }, { label: `Option B`, detail: `` }],
  context: `Context for ${n}`,
  since: new Date(Date.parse(NOW) - n * 60_000).toISOString(),
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-${String(n).padStart(12, `0`)}`,
  answer: null,
  ...over,
})

const makeOverview = (rows: WaitingRow[]): EngineOverview => ({
  now: NOW,
  project: null,
  repo: null,
  projects: [`seed`],
  banner: {
    now: NOW,
    paused: null,
    todayMicros: 0,
    limitsUsd: 200,
    held: [],
  },
  kpis: null,
  runs: null,
  running: [],
  anyLeadLimit: true,
  leadLimit: null,
  spend7Micros: null,
  account: null,
  review: null,
  waiting: { rows, checkedAt: NOW, failures: [] },
  queue: null,
})

async function mount(props: Partial<NeedsYouScreenProps> = {}): Promise<void> {
  if (!root) {
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
  }
  const full: NeedsYouScreenProps = {
    overview: makeOverview([]),
    failure: null,
    onRetry: () => {},
    online: true,
    answering: new Map(),
    answeredHere: new Set(),
    onAnswer: () => {},
    onUndo: () => {},
    runHref: (id) => `/runs/${id}`,
    ...props,
  }
  await act(() =>
    render(
      <I18nContext.Provider value={ENGLISH}>
        <FormatContext.Provider value={FORMAT}>
          <NeedsYouScreen {...full} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e="${e2e}"]`)
const all = (e2e: string) => [...document.querySelectorAll<HTMLElement>(`[data-e2e="${e2e}"]`)]

describe(`splitFirstSentence`, () => {
  it(`splits on the first sentence ending within 140 chars`, () => {
    expect(splitFirstSentence(`Ship this today? We already passed CI and review.`))
      .toEqual({
        heading: `Ship this today?`,
        rest: `We already passed CI and review.`,
      })
  })

  it(`keeps the whole text as heading when the first sentence exceeds 140 chars`, () => {
    const long = `${`a`.repeat(145)}. Second sentence here.`
    expect(splitFirstSentence(long)).toEqual({ heading: long, rest: `` })
  })

  it(`keeps text without a sentence boundary as heading`, () => {
    expect(splitFirstSentence(`Just a short title`)).toEqual({
      heading: `Just a short title`,
      rest: ``,
    })
  })
})

describe(`NeedsYouScreen`, () => {
  it(`groups items into Do first and When you can ordered oldest first`, async () => {
    const dOld = makeRow(10, { kind: `decision`, title: `Old decision?` })
    const dNew = makeRow(2, {
      kind: `blocked`,
      title: `New blocked?`,
      options: [],
      ask: false,
      askId: null,
    })
    const wOld = makeRow(20, { kind: `action`, title: `Old action`, options: [] })
    const wNew = makeRow(1, { kind: `manual`, title: `New manual`, options: [] })
    await mount({ overview: makeOverview([dNew, wNew, dOld, wOld]) })

    expect(one(`needs-you-heading-do-first`)?.textContent).toBe(`Do first · 2`)
    expect(one(`needs-you-heading-when-you-can`)?.textContent).toBe(`When you can · 2`)
    expect(one(`needs-you-first-line`)?.textContent).toBe(`2 to do first · 2 when you can`)

    // Oldest Do first (dOld) is open initially as h3.
    const openHeading = one(`needs-you-open-card`)?.querySelector(`h3`)
    expect(openHeading?.textContent).toBe(`Old decision?`)

    // Closed rows have fixed height classes (h-24 sm:h-16) and aria-expanded="false".
    const closed = all(`needs-you-closed-row`)
    expect(closed.length).toBe(3)
    for (const row of closed) {
      expect(row.getAttribute(`aria-expanded`)).toBe(`false`)
      expect(row.className).toContain(`h-24`)
      expect(row.className).toContain(`sm:h-16`)
    }
  })

  it(`moves between unanswered items with j and k and stops at ends`, async () => {
    const r1 = makeRow(3, { title: `First?` })
    const r2 = makeRow(2, { title: `Second?` })
    await mount({ overview: makeOverview([r1, r2]) })

    const press = (key: string): void => {
      window.document.body.dispatchEvent(
        new window.KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true }),
      )
    }

    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`First?`)
    // k at first item stays on first item.
    await act(() => press(`k`))
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`First?`)
    // j advances to second item.
    await act(() => press(`j`))
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`Second?`)
    // j at last item stays on last item.
    await act(() => press(`j`))
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`Second?`)
    // k goes back to first item.
    await act(() => press(`k`))
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`First?`)
  })

  it(`shows loading skeletons after 300ms with status label`, async () => {
    using time = new FakeTime(NOW)
    await mount({ overview: null })
    expect(one(`needs-you-loading`)?.getAttribute(`aria-label`)).toBe(`Loading what needs you`)
    expect(all(`needs-you-skeleton-row`).length).toBe(0)
    await act(() => time.tick(350))
    expect(all(`needs-you-skeleton-row`).length).toBeGreaterThan(0)
  })

  it(`shows error, refused, empty, offline-empty, offline-with-items, and linked-gone states`, async () => {
    await mount({ overview: null, failure: `unreachable` })
    expect(one(`needs-you-error`)?.textContent).toContain(`Couldn't load what needs you.`)

    await mount({ overview: null, failure: `refused` })
    expect(one(`needs-you-error`)?.textContent).toContain(
      `The server refused to show what needs you.`,
    )

    await mount({ overview: null, online: false })
    expect(one(`needs-you-offline-empty`)?.textContent).toContain(`You're offline.`)

    await mount({ overview: makeOverview([]) })
    expect(one(`needs-you-empty`)?.textContent).toContain(`Nothing needs you`)

    const r1 = makeRow(1)
    await mount({ overview: makeOverview([r1]), online: false })
    expect(one(`needs-you-first-line`)?.textContent).toBe(
      `You're offline. You can answer once you're back online.`,
    )

    if (root) {
      await act(() => render(null, root!))
      root.remove()
      root = null
    }
    await mount({ overview: makeOverview([r1]), initialItemKey: `missing-key` })
    expect(one(`needs-you-first-line`)?.textContent).toBe(
      `This was already answered or closed.`,
    )
  })

  it(`supports group-scoped titles`, async () => {
    await mount({ overview: makeOverview([]), group: `NeatSoft` })
    expect(one(`needs-you-title`)?.textContent).toBe(`Needs you · ⁨NeatSoft⁩`)

    await mount({
      overview: makeOverview([]),
      allGroups: { pressed: true, onToggle: () => {} },
    })
    expect(one(`needs-you-title`)?.textContent).toBe(`Needs you · All my groups`)
  })

  it(`caps each group at 50 rows with Show N more`, async () => {
    const rows = Array.from({ length: 53 }, (_, i) => makeRow(i + 1))
    await mount({ overview: makeOverview(rows) })
    const more = one(`needs-you-show-more-do-first`)
    expect(more?.textContent).toBe(`Show 3 more`)
    await act(() => more!.click())
    expect(one(`needs-you-show-more-do-first`)).toBeNull()
  })

  it(`keeps an open row's text and note when answered elsewhere, with a Next button`, async () => {
    const r1 = makeRow(2, { title: `First?`, context: `Important context` })
    const r2 = makeRow(1, { title: `Second?` })
    const notesMap = new Map([[waitingKey(r1), `My draft note`]])
    const notes = {
      get: (k: string) => notesMap.get(k),
      set: (k: string, v: string) => notesMap.set(k, v),
    }
    await mount({ overview: makeOverview([r1, r2]), notes })
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`First?`)

    // r1 disappears without being in answeredHere -> answered elsewhere.
    await mount({ overview: makeOverview([r2]), notes })
    const elsewhere = one(`needs-you-open-elsewhere`)
    expect(elsewhere?.textContent).toContain(`First?`)
    expect(elsewhere?.textContent).toContain(`Important context`)
    expect(elsewhere?.textContent).toContain(`My draft note`)
    expect(elsewhere?.textContent).toContain(`Answered elsewhere.`)
    await act(() => one(`needs-you-next`)!.click())
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`Second?`)
  })

  it(`collapses an answered item into a fixed-height row with an inline Undo button`, async () => {
    const r1 = makeRow(2, { title: `First?` })
    const r2 = makeRow(1, { title: `Second?` })
    const undone: string[] = []
    await mount({
      overview: makeOverview([r1, r2]),
      onUndo: (id) => void undone.push(id),
    })

    // Simulate r1 being answered here and r2 becoming open.
    const answerId = `01900000-0000-7000-8000-00000000aaaa`
    const answeredR1: WaitingRow = {
      ...r1,
      answer: { id: answerId, kind: `answer`, option: `Option A`, note: null, at: NOW },
    }
    await mount({
      overview: makeOverview([answeredR1, r2]),
      answeredHere: new Set([waitingKey(r1)]),
      onUndo: (id) => void undone.push(id),
    })
    const row = one(`needs-you-answered-row`)
    expect(row?.textContent).toContain(`✓ Answered: Option A`)
    expect(row?.className).toContain(`h-24`)
    expect(row?.className).toContain(`sm:h-16`)
    await act(() => one(`needs-you-row-undo`)!.click())
    expect(undone).toEqual([answerId])
  })

  it(`keeps the next open item at the same screen y after answering and adds spacer when short`, async () => {
    const r1 = makeRow(3, { title: `First?` })
    const r2 = makeRow(2, { title: `Second?` })
    const r3 = makeRow(1, { title: `Third?` })
    const origScrollBy = globalThis.scrollBy
    const origInnerHeight = globalThis.innerHeight
    const origScrollY = globalThis.scrollY
    const scrolls: number[] = []
    let currentScrollY = 0
    const docEl = window.document.documentElement
    const origScrollHeight = Object.getOwnPropertyDescriptor(docEl, `scrollHeight`)
    Object.defineProperty(docEl, `scrollHeight`, {
      configurable: true,
      get: () => 950 + parseInt(one(`needs-you-spacer`)?.style.height || `0`, 10),
    })
    Object.assign(globalThis, {
      innerHeight: 900,
      scrollY: 0,
      scrollBy: (_x: number, y: number) => {
        scrolls.push(y)
        currentScrollY += y
        Object.assign(globalThis, { scrollY: currentScrollY })
      },
    })
    const origGetRect = window.Element.prototype.getBoundingClientRect
    window.Element.prototype.getBoundingClientRect = function () {
      const e2e = this.getAttribute(`data-e2e`)
      if (e2e === `needs-you-open-card`) {
        const heading = this.querySelector(`h3`)?.textContent
        // Before answering, First? sits at y=200. After answering, Second? renders at y=264 (64px lower)
        // because the answered row sits above it.
        const base = heading === `Second?` ? 264 : 200
        const top = base - currentScrollY
        return new window.DOMRect(0, top, 600, 120)
      }
      return origGetRect.call(this)
    }
    try {
      await mount({ overview: makeOverview([r1, r2, r3]) })
      expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`First?`)
      const btn = [...one(`needs-you-open-card`)!.querySelectorAll(`button`)].find((b) =>
        b.textContent?.includes(`Option A`)
      )
      await act(() => btn!.click())
      expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`Second?`)
      // Should have scrolled by +64px to align Second? with First?'s previous y=200.
      expect(scrolls.reduce((a, b) => a + b, 0)).toBe(64)
      // Since scrollHeight (950) - innerHeight (900) = 50 < 64, spacerHeight must be added (>= 14).
      const spacer = one(`needs-you-spacer`)
      expect(spacer).not.toBeNull()
      expect(parseInt(spacer!.style.height, 10)).toBeGreaterThanOrEqual(14)
    } finally {
      window.Element.prototype.getBoundingClientRect = origGetRect
      if (origScrollHeight) Object.defineProperty(docEl, `scrollHeight`, origScrollHeight)
      else delete (docEl as unknown as Record<string, unknown>).scrollHeight
      Object.assign(globalThis, {
        scrollBy: origScrollBy,
        innerHeight: origInnerHeight,
        scrollY: origScrollY,
      })
    }
  })

  it(`reopens an undone item in its place and focuses its heading`, async () => {
    const r1 = makeRow(2, { title: `First?` })
    const r2 = makeRow(1, { title: `Second?` })
    const answerId = `01900000-0000-7000-8000-00000000bbbb`
    const answeredR1: WaitingRow = {
      ...r1,
      answer: { id: answerId, kind: `answer`, option: `Option A`, note: null, at: NOW },
    }
    await mount({ overview: makeOverview([r1, r2]) })
    // r1 is answered here; r2 opens.
    await mount({
      overview: makeOverview([answeredR1, r2]),
      answeredHere: new Set([waitingKey(r1)]),
    })
    expect(one(`needs-you-answered-row`)).not.toBeNull()
    expect(one(`needs-you-open-card`)?.querySelector(`h3`)?.textContent).toBe(`Second?`)

    // Undo completes: r1 becomes unanswered again and leaves answeredHere.
    await mount({
      overview: makeOverview([r1, r2]),
      answeredHere: new Set(),
    })
    const openHeading = one(`needs-you-open-card`)?.querySelector(`h3`)
    expect(openHeading?.textContent).toBe(`First?`)
    expect(window.document.activeElement).toBe(openHeading)
  })
})
