/**
 * Now's answer panel in a happy-dom page: Answer next and Enter open it, the keys answer from it,
 * focus lands on each next question, and the rows say what they were answered with.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { EngineOverview, WaitingAnswer, WaitingRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import type { NowAnswer } from "./now-answer-panel.tsx"
import { NowScreen, type NowScreenProps } from "./now-screen.tsx"
import { NOW_TEXT, savedTitle } from "./now-text.ts"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { ARABIC, ENGLISH, englishLeft, PSEUDO } from "./i18n-testing.ts"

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

/** Every answer the screen sent, with the title of the row it answered. */
type Sent = { title: string; answer: NowAnswer }[]

/** Renders Now over `rows`; a second call re-renders the same root, as a new read would. */
async function mount(
  rows: WaitingRow[],
  props: Partial<NowScreenProps> = {},
  translator = ENGLISH,
): Promise<Sent> {
  const sent: Sent = []
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <NowScreen
            overview={overview(rows)}
            failure={null}
            onRetry={() => {}}
            online
            connection="open"
            runHref={(id) => `/runs/${id}`}
            onOpenUrl={() => {}}
            onAnswer={(row, answer) => sent.push({ title: row.title, answer })}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  // The card's focus and the panel's next row arrive in effects, after a frame.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  return sent
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e="${e2e}"]`)
const all = (e2e: string) => [...document.querySelectorAll<HTMLElement>(`[data-e2e="${e2e}"]`)]
const panel = () => one(`now-answer-panel`)
const question = () => panel()?.querySelector(`h2`)?.textContent ?? null

/** Presses a key on `target`, as a keyboard with `code` under it would. */
async function press(key: string, code: string, target?: Element, altKey = false) {
  await act(() => {
    ;(target ?? document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        altKey,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

describe(`Now's Answer next`, () => {
  it(`opens the oldest unanswered ask with a, its question focused, and none when nothing waits`, async () => {
    await mount([ask(1, { answer: answer() }), ask(2), ask(3)])
    expect(one(`now-answer-next`)?.textContent).toContain(NOW_TEXT.answerNext)
    await press(`a`, `KeyA`, document.body)
    expect(question()).toBe(`Question 2?`)
    expect(document.activeElement?.textContent).toBe(`Question 2?`)
    expect(panel()?.textContent).toContain(`1 of 2`)
    await act(() => render(null, root!))
    await mount([ask(1, { answer: answer() })])
    expect(one(`now-answer-next`)).toBeNull()
  })

  it(`opens the highlighted row with Enter`, async () => {
    await mount([ask(1), ask(2)])
    await press(`j`, `KeyJ`, document.body)
    await press(`j`, `KeyJ`, document.body)
    await press(`Enter`, `Enter`, document.body)
    expect(question()).toBe(`Question 2?`)
  })
})

describe(`Now's ask opener, for the palette`, () => {
  it(`opens the panel on the ask with that key, focused on its question, and drops on unmount`, async () => {
    let opener: ((key: string) => void) | null = null
    await mount([ask(1), ask(2, { kind: `blocked` }), ask(3)], {
      onAskOpener: (open) => opener = open,
    })
    expect(panel()).toBeNull()
    await act(() => opener!(askId(2)))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(question()).toBe(`Question 2?`)
    expect(panel()!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.textContent).toBe(`Question 2?`)
    await act(() => render(null, root!))
    expect(opener).toBeNull()
  })

  it(`opens nothing for a key no unanswered row has`, async () => {
    let opener: ((key: string) => void) | null = null
    await mount([ask(1, { answer: answer() }), ask(2)], { onAskOpener: (open) => opener = open })
    await act(() => opener!(askId(1)))
    await act(() => opener!(`no-such-key`))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(panel()).toBeNull()
  })

  it(`opens an ask that arrived after the screen mounted`, async () => {
    let opener: ((key: string) => void) | null = null
    await mount([ask(1)], { onAskOpener: (open) => opener = open })
    await mount([ask(1), ask(4)], { onAskOpener: (open) => opener = open })
    await act(() => opener!(askId(4)))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(question()).toBe(`Question 4?`)
  })
})

describe(`Now's answer panel`, () => {
  it(`chooses option 2 with the 2 key, sends its index, and moves focus to the next question`, async () => {
    const rows = [ask(1), ask(2)]
    const sent = await mount(rows)
    await press(`a`, `KeyA`, document.body)
    await press(`2`, `Digit2`)
    expect(sent).toEqual([{ title: `Question 1?`, answer: { option: 1 } }])
    // The view saves it and the next read carries the answer.
    await mount([{ ...rows[0], answer: answer({ option: `Wait a week` }) }, rows[1]])
    expect(question()).toBe(`Question 2?`)
    expect(document.activeElement?.textContent).toBe(`Question 2?`)
    expect(all(`now-needs-row`)[1].textContent).toContain(`Answered: Wait a week · 09:32`)
  })

  it(`marks a manual step done with e, and closes with focus on Now's heading once nothing waits`, async () => {
    const step = ask(1, { kind: `manual`, options: [], context: `` })
    const sent = await mount([step])
    await press(`a`, `KeyA`, document.body)
    await press(`e`, `KeyE`)
    expect(sent).toEqual([{ title: `Question 1?`, answer: {} }])
    await mount([{ ...step, answer: answer({ kind: `done`, option: null }) }])
    expect(panel()).toBeNull()
    expect(document.activeElement?.tagName).toBe(`H1`)
    expect(one(`now-needs-row`)?.textContent).toContain(`Answered: Done · 09:32`)
  })

  it(`answers a question with what was typed, trimmed`, async () => {
    const sent = await mount([ask(1, { kind: `question`, options: [] })])
    await act(() => one(`now-answer-next`)!.click())
    expect(panel()?.textContent).toContain(`Your answer`)
    const field = panel()!.querySelector(`textarea`)!
    await act(() => {
      field.value = `  Use Postgres  `
      field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    const send = [...panel()!.querySelectorAll(`button`)].find((button) =>
      button.textContent?.includes(`Send answer`)
    )!
    await act(() => send.click())
    expect(sent).toEqual([{ title: `Question 1?`, answer: { note: `Use Postgres` } }])
  })

  it(`offers a GitHub question's options as a decision's, with its issue's question as context`, async () => {
    const sent = await mount([ask(1, { kind: `question`, reason: `Pick a licence.`, context: `` })])
    await press(`a`, `KeyA`, document.body)
    expect(panel()?.textContent).toContain(`Wait a week`)
    expect(panel()?.textContent).toContain(`Pick a licence.`)
    await press(`2`, `Digit2`)
    expect(sent).toEqual([{ title: `Question 1?`, answer: { option: 1 } }])
  })

  it(`does nothing for 1, e or j while single-key shortcuts are off`, async () => {
    const sent = await mount([ask(1), ask(2, { kind: `manual`, options: [] })], {
      singleKeys: false,
    })
    await act(() => one(`now-answer-next`)!.click())
    await press(`1`, `Digit1`)
    await press(`j`, `KeyJ`)
    expect([sent.length, question()]).toEqual([0, `Question 1?`])
    await act(() => one(`now-panel-next`)!.click())
    await press(`e`, `KeyE`)
    expect([sent.length, question()]).toEqual([0, `Question 2?`])
  })

  it(`opens nothing with a, and stays on the ask with k, while single-key shortcuts are off`, async () => {
    await mount([ask(1), ask(2)], { singleKeys: false })
    await press(`a`, `KeyA`, document.body)
    expect(question()).toBeNull()
    await act(() => one(`now-answer-next`)!.click())
    await act(() => one(`now-panel-next`)!.click())
    await press(`k`, `KeyK`)
    expect(question()).toBe(`Question 2?`)
  })

  it(`shows the last answer's confirmation and Undo in the panel, and its Undo calls back`, async () => {
    let undone = 0
    const changes: boolean[] = []
    const status = { text: en(`AnswerPanel.answerSaved`), hint: `Ctrl+Z undoes it.`, undo: true }
    const props = {
      status,
      onUndo: () => undone++,
      onPanelChange: (open: boolean) => changes.push(open),
    }
    await mount([ask(1), ask(2)], props)
    await press(`a`, `KeyA`, document.body)
    const line = one(`now-answer-status`)!
    expect([line.getAttribute(`role`), line.textContent]).toEqual([
      `status`,
      `Answer saved. Ctrl+Z undoes it.`,
    ])
    // The key's hint shows only with a fine pointer, as the buttons' key hints do.
    expect(line.querySelector(`span`)?.className).toBe(`hidden pointer-fine:inline`)
    await act(() => one(`now-answer-status-undo`)!.click())
    expect([undone, document.activeElement === line]).toEqual([1, true])
    await mount([ask(1), ask(2)], {
      ...props,
      status: { text: en(`AnswerPanel.undone`), undo: false },
    })
    expect([line.textContent, one(`now-answer-status-undo`) === null]).toEqual([
      en(`AnswerPanel.undone`),
      true,
    ])
    await act(() => one(`now-answer-panel`)!.querySelector(`button`)!.click())
    expect(changes).toEqual([true, false])
  })

  it(`moves to the next and previous ask with j and k`, async () => {
    await mount([ask(1), ask(2), ask(3)])
    await press(`a`, `KeyA`, document.body)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    expect(question()).toBe(`Question 3?`)
    await press(`k`, `KeyK`)
    expect([question(), panel()?.textContent?.includes(`2 of 3`)]).toEqual([`Question 2?`, true])
  })

  it(`moves with j and k while focus is on an option`, async () => {
    await mount([ask(1), ask(2)])
    await press(`a`, `KeyA`, document.body)
    const option = panel()!.querySelector<HTMLElement>(`[role="group"] button`)!
    option.focus()
    await press(`j`, `KeyJ`, option)
    expect(question()).toBe(`Question 2?`)
    await press(`k`, `KeyK`, panel()!.querySelector(`[role="group"] button`)!)
    expect(question()).toBe(`Question 1?`)
  })

  it(`moves with Alt and an arrow while typing a note, where j only types`, async () => {
    await mount([ask(1, { kind: `question`, options: [] }), ask(2), ask(3)])
    await press(`a`, `KeyA`, document.body)
    const field = () => panel()!.querySelector(`textarea`)!
    await press(`j`, `KeyJ`, field())
    expect(question()).toBe(`Question 1?`)
    await press(`ArrowDown`, `ArrowDown`, field(), true)
    expect(question()).toBe(`Question 2?`)
    await press(`ArrowUp`, `ArrowUp`, document.body, true)
    expect(question()).toBe(`Question 1?`)
  })

  it(`moves with Alt and an arrow while single-key shortcuts are off`, async () => {
    await mount([ask(1), ask(2)], { singleKeys: false })
    await act(() => one(`now-answer-next`)!.click())
    await press(`ArrowDown`, `ArrowDown`, undefined, true)
    expect(question()).toBe(`Question 2?`)
  })

  it(`shows Next's and Previous' keys on the button, in its tooltip and to screen readers`, async () => {
    await mount([ask(1), ask(2)])
    await press(`a`, `KeyA`, document.body)
    const next = one(`now-panel-next`)!
    expect([
      next.getAttribute(`aria-label`),
      next.getAttribute(`title`),
      next.getAttribute(`aria-keyshortcuts`),
      one(`now-panel-next-key`)?.textContent,
      one(`now-panel-previous`)?.getAttribute(`aria-keyshortcuts`),
    ]).toEqual([`Next ask`, `Next ask (J or Alt+↓)`, `J Alt+ArrowDown`, `J`, `K Alt+ArrowUp`])
    await mount([ask(1), ask(2)], { singleKeys: false })
    expect([
      one(`now-panel-next`)!.getAttribute(`title`),
      one(`now-panel-next`)!.getAttribute(`aria-keyshortcuts`),
    ]).toEqual([`Next ask (Alt+↓)`, `Alt+ArrowDown`])
  })

  it(`says nothing is posted on an outsider's item, and offers Mark done`, async () => {
    await mount([ask(1, { kind: `outside`, options: [], context: `` })])
    await press(`a`, `KeyA`, document.body)
    expect(panel()?.textContent).toContain(en(`AnswerPanel.outsideNotice`))
    expect(panel()?.textContent).toContain(`Mark done`)
    expect(panel()?.textContent).toContain(`Outside author`)
  })

  it(`shows the error of a failed answer in the panel, and disables the card while it saves`, async () => {
    const rows = [ask(1)]
    await mount(rows, { answering: { key: askId(1), pending: true, error: null } })
    await press(`a`, `KeyA`, document.body)
    const options = [...panel()!.querySelectorAll(`[role="group"] button`)]
    expect(options.every((button) => (button as HTMLButtonElement).disabled)).toBe(true)
    await mount(rows, {
      answering: { key: askId(1), pending: false, error: en(`AnswerPanel.alreadyHandled`) },
    })
    expect(one(`now-answer-error`)?.textContent).toBe(en(`AnswerPanel.alreadyHandled`))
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

describe(`The answer panel in another language`, () => {
  const RUN = `01a1cd00-0000-7000-8000-000000000001`
  const linked = (over: Partial<WaitingRow> = {}) =>
    ask(1, { runId: RUN, url: `https://github.com/spy4x/ringmaster/issues/191`, ...over })
  const meta = () => one(`now-answer-meta`)?.textContent

  it(`leaves no English word in en-XA but the row's data and its duration`, async () => {
    const status = { text: PSEUDO.t(`AnswerPanel.answerSaved`), undo: true }
    await mount([linked(), ask(2)], { status, onUndo: () => {} }, PSEUDO)
    await press(`a`, `KeyA`, document.body)
    const row = ask(1)
    expect(
      englishLeft(panel()!, [
        row.title,
        row.project,
        row.context,
        `#191`,
        ...row.options.flatMap((option) => [option.label, option.detail]),
        // Durations stay English until spy4x/ringmaster#539; the keys are key names.
        /\b\d+ (min|h|d)\b/g,
        /\b(J|K|Alt\+[↑↓])\b/g,
      ]),
    ).toEqual([])
  })

  it(`shows Back, Previous, Next, Undo and Open on GitHub in Arabic`, async () => {
    await mount([linked(), ask(2)], { status: { text: ``, undo: true }, onUndo: () => {} }, ARABIC)
    await press(`a`, `KeyA`, document.body)
    const words = [
      panel()!.querySelector(`button`)?.textContent,
      one(`now-panel-previous`)?.getAttribute(`aria-label`),
      one(`now-panel-next`)?.getAttribute(`aria-label`),
      one(`now-answer-status-undo`)?.textContent,
      panel()!.querySelector(`a[target="_blank"]`)?.textContent,
    ]
    expect(words).toEqual([`رجوع`, `الطلب السابق`, `الطلب التالي`, `تراجع`, `فتح على GitHub`])
    // The Arabic translator isolates each value, so "#191" and the keys keep their order.
    const label = ARABIC.t(`AnswerPanel.next`)
    expect(one(`now-panel-next`)?.getAttribute(`title`)).toBe(
      ARABIC.t(`AnswerPanel.withKeys`, { label, first: `J`, second: `Alt+↓` }),
    )
    expect(one(`now-panel-next`)?.getAttribute(`title`)).toContain(`أو`)
    expect(meta()).toContain(ARABIC.t(`AnswerPanel.runOn`, { issue: `#191` }))
    expect(panel()?.textContent).toContain(
      ARABIC.t(`DecisionDock.position`, { index: 1, total: 2 }),
    )
  })

  it(`links the run by its issue, or as "its run" when it has none`, async () => {
    await mount([linked(), ask(2)])
    await press(`a`, `KeyA`, document.body)
    expect(meta()).toBe(`ringmaster · run on #191 · 3 h ago · Open on GitHub`)
    await mount([linked({ issue: null, url: null }), ask(2)])
    expect(meta()).toBe(`ringmaster · its run · 3 h ago`)
  })

  it(`shows the outside notice only on an outsider's row`, async () => {
    await mount([ask(1), ask(2, { kind: `outside`, options: [], context: `` })])
    await press(`a`, `KeyA`, document.body)
    expect(panel()?.textContent).not.toContain(en(`AnswerPanel.outsideNotice`))
    await press(`j`, `KeyJ`)
    expect(panel()?.textContent).toContain(en(`AnswerPanel.outsideNotice`))
  })
})
