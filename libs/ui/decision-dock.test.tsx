// deno-lint-ignore-file ui-text/no-literal
/**
 * The decision dock, `DecisionDock`, in a happy-dom page: one test per row of the state table in
 * spy4x/ringmaster#473 that the screen owns. The rest are the controller's
 * (`apps/spa/src/views/answer-undo.test.ts`) and the device setting's
 * (`apps/spa/src/state/decision-dock.test.ts`).
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { FakeTime } from "@std/testing/time"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import { needsYouCount, waitingKey, type WaitingRow } from "@domain/engine"
import { isolate } from "@spy4x/preact-ui/bdi"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { DecisionDock, type DecisionDockProps, dockRows, dockVisible } from "./decision-dock.tsx"
import type { NowAnswer } from "./now-answer-panel.tsx"

const NOW = Date.parse(`2026-11-12T10:00:00.000Z`)
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const RUN = `01900000-0000-7000-8000-0000000000a1`

let asks = 0
const ask = (over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `ringmaster`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `acme/ringmaster#191`,
  runId: RUN,
  reason: ``,
  options: [{ label: `Ship today`, detail: `CI is green` }, { label: `Wait`, detail: `` }],
  context: `One flaky test`,
  since: ago(120),
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-${String(++asks).padStart(12, `0`)}`,
  answer: null,
  ...over,
})

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  Node: globalThis.Node,
  ResizeObserver: globalThis.ResizeObserver,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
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

/** What the dock called back with. */
interface Calls {
  answers: { title: string; answer: NowAnswer }[]
  undos: number
  elsewhere: number
  opened: boolean[]
}

type Props = Partial<Omit<DecisionDockProps, `open`>> & { open?: boolean }

/** Holds `open` as the app does, so the toggle and Escape change it. */
function Host({ props, calls }: { props: Props; calls: Calls }) {
  const [open, setOpen] = useState(props.open ?? true)
  return (
    <FormatContext.Provider value={formats}>
      <h1>Projects</h1>
      <button type="button" data-e2e="outside">Outside</button>
      <DecisionDock
        rows={[ask()]}
        now={NOW}
        online
        answering={new Map()}
        status={null}
        answeredHere={new Set()}
        onAnswer={(row, answer) => calls.answers.push({ title: row.title, answer })}
        onUndo={() => calls.undos++}
        onAnsweredElsewhere={() => calls.elsewhere++}
        singleKeys
        runHref={(id) => `/runs/${id}`}
        {...props}
        open={open}
        onOpenChange={(next) => {
          calls.opened.push(next)
          setOpen(next)
        }}
      />
    </FormatContext.Provider>
  )
}

/** Renders the dock with `props`; `set` re-renders it with new ones, as a new read would. */
async function mount(props: Props = {}) {
  const calls: Calls = { answers: [], undos: 0, elsewhere: 0, opened: [] }
  root = document.createElement(`div`)
  document.body.append(root)
  let current = props
  const draw = () => render(<Host props={current} calls={calls} />, root!)
  await act(draw)
  return {
    calls,
    set: async (next: Props) => {
      current = { ...current, ...next }
      await act(draw)
    },
  }
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e="${e2e}"]`)
const question = () => document.querySelector<HTMLElement>(`[data-e2e=dock-body] h2`)
const toggle = () => one(`dock-toggle`)!
/** A new failed answer, as the answers state holds one. */
const failure = (row: WaitingRow) => ({
  row,
  pending: false,
  error: `Couldn't save the answer.`,
})
const announced = () => one(`decision-dock-announce`)?.textContent ?? ``

async function press(
  key: string,
  target: Element = document.body,
  modifiers: { ctrlKey?: boolean } = {},
) {
  await act(() => {
    target.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        bubbles: true,
        cancelable: true,
        ...modifiers,
      }) as unknown as Event,
    )
  })
}

async function focus(element: HTMLElement) {
  await act(() => element.focus())
}

describe(`what the dock holds`, () => {
  it(`renders no dock when no decision or question waits`, async () => {
    await mount({ rows: [] })
    expect(one(`dock`)).toBeNull()
  })

  it(`holds every unanswered kind, newest first, as many as the rail's count`, () => {
    const rows = [
      ask({ title: `Blocked`, kind: `blocked`, ask: false, askId: null, since: ago(50) }),
      ask({ title: `Outside`, kind: `outside`, since: ago(40) }),
      ask({ title: `Decide`, since: ago(10) }),
      ask({ title: `Manual`, kind: `manual`, since: ago(30) }),
      ask({ title: `Done`, answer: { id: `x` } as WaitingRow[`answer`] }),
    ]
    expect(dockRows(rows).map((row) => row.title)).toEqual([
      `Decide`,
      `Manual`,
      `Outside`,
      `Blocked`,
    ])
    const overview = { waiting: { rows }, banner: {} } as Parameters<typeof needsYouCount>[0]
    expect(needsYouCount(overview)).toBe(4)
  })

  it(`keeps the input order of rows that wait since the same time`, () => {
    const rows = [ask({ title: `A` }), ask({ title: `B`, kind: `manual` }), ask({ title: `C` })]
    expect(dockRows(rows).map((row) => row.title)).toEqual([`A`, `B`, `C`])
  })

  it(`skips the rows of the run whose page is open, which that page answers in place`, () => {
    const other = `01900000-0000-7000-8000-0000000000f1`
    const rows = [ask({ title: `This run` }), ask({ title: `Other run`, runId: other })]
    expect(dockRows(rows, RUN).map((row) => row.title)).toEqual([`Other run`])
  })

  it(`is not visible while nothing waits`, () => {
    expect(dockVisible([], true, null)).toBe(false)
  })
})

describe(`the dock's header`, () => {
  it(`shows no position or arrows for one item, and links the project and issue to the run`, async () => {
    await mount()
    expect(one(`decision-dock-position`)).toBeNull()
    expect(one(`decision-dock-next`)).toBeNull()
    const link = one(`decision-dock-run`)!
    expect(link.textContent).toContain(`ringmaster`)
    expect(link.textContent).toContain(`· #191`)
    expect(link.getAttribute(`href`)).toBe(`/runs/${RUN}`)
    expect(link.getAttribute(`title`)).toBe(`Open the run`)
    // The card's meta line keeps only the age (and GitHub, when the row has an address).
    expect(one(`now-answer-meta`)!.textContent).toBe(`2 h ago · Open on GitHub`)
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 1`)
  })

  it(`says "2 of 3" while reading the second, and j and k move only with focus inside`, async () => {
    const rows = [ask({ title: `First` }), ask({ title: `Second` }), ask({ title: `Third` })]
    await mount({ rows })
    await focus(one(`decision-dock-next`)!)
    await press(`j`, document.activeElement!)
    expect(question()!.textContent).toBe(`Second`)
    expect(one(`decision-dock-position`)!.textContent).toBe(`2 of 3`)
    expect(document.activeElement).toBe(question())
    // Outside the dock, j belongs to the page.
    await focus(one(`outside`)!)
    await press(`j`, one(`outside`)!)
    expect(question()!.textContent).toBe(`Second`)
    await focus(question()!)
    await press(`k`, question()!)
    expect(question()!.textContent).toBe(`First`)
  })

  for (
    const [single, keys, shown] of [
      [true, [`J Alt+ArrowDown`, `K Alt+ArrowUp`], [`J or Alt+↓`, `K or Alt+↑`]],
      [false, [`Alt+ArrowDown`, `Alt+ArrowUp`], [`Alt+↓`, `Alt+↑`]],
    ] as const
  ) {
    it(`names Next's and Previous's keys in a tooltip, not in the button, single keys ${single ? `on` : `off`}`, async () => {
      await mount({ rows: [ask({ title: `First` }), ask({ title: `Second` })], singleKeys: single })
      for (const [index, name] of [`next`, `previous`].entries()) {
        const button = one(`decision-dock-${name}`)!
        const label = name === `next` ? `Next` : `Previous`
        expect(button.getAttribute(`aria-label`)).toBe(label)
        expect(button.getAttribute(`aria-keyshortcuts`)).toBe(keys[index])
        expect(button.textContent).toBe(``)
        expect(button.hasAttribute(`title`)).toBe(false)
        const tip = document.getElementById(button.getAttribute(`aria-describedby`)!)!
        expect(tip.getAttribute(`role`)).toBe(`tooltip`)
        expect(tip.textContent).toBe(`${label} (${shown[index]})`)
      }
    })
  }
})

describe(`the kind filter and wrapping`, () => {
  const chip = (kind: string) => one(`decision-dock-filter-${kind}`) as HTMLInputElement | null
  const position = () => one(`decision-dock-position`)?.textContent
  const mixed = () => [
    ask({ title: `D1`, since: ago(10) }),
    ask({ title: `M1`, kind: `manual`, since: ago(20) }),
    ask({ title: `D2`, since: ago(30) }),
  ]

  it(`scrolls a focused chip's whole label into view, not only its hidden radio`, async () => {
    await mount({ rows: mixed() })
    const scrolled: Element[] = []
    const label = chip(`manual`)!.closest(`label`)!
    label.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    await act(() => chip(`manual`)!.focus())
    expect(scrolled).toEqual([label])
  })

  it(`shows no filter while one kind waits`, async () => {
    await mount({ rows: [ask(), ask({ title: `Other` })] })
    expect(chip(`all`)).toBeNull()
    expect(document.querySelector(`input[name=decision-dock-kind]`)).toBeNull()
  })

  it(`offers All and each waiting kind with its count, in the badges' order`, async () => {
    await mount({ rows: [ask({ kind: `manual` }), ask({ title: `D1` }), ask({ title: `D2` })] })
    const labels = [...document.querySelectorAll(`input[name=decision-dock-kind]`)]
      .map((radio) => radio.closest(`label`)?.textContent)
    expect(labels).toEqual([`All 3`, `Decision 2`, `Manual step 1`])
  })

  it(`narrows to one kind, counts the position in it, keeps the toggle's total, and goes back`, async () => {
    await mount({ rows: mixed() })
    expect(question()!.textContent).toBe(`D1`)
    await act(() => chip(`decision`)!.click())
    expect(position()).toBe(`1 of 2`)
    await act(() => one(`decision-dock-next`)!.click())
    expect(question()!.textContent).toBe(`D2`)
    await act(() => chip(`manual`)!.click())
    expect(question()!.textContent).toBe(`M1`)
    expect(position()).toBeUndefined()
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 3`)
    await act(() => chip(`all`)!.click())
    expect(question()!.textContent).toBe(`D1`)
    expect(position()).toBe(`1 of 3`)
  })

  it(`falls back to All when the last row of the chosen kind leaves`, async () => {
    const rows = mixed()
    const dock = await mount({ rows })
    await act(() => chip(`manual`)!.click())
    await dock.set({ rows: [rows[0], rows[2]] })
    expect(chip(`all`)).toBeNull()
    expect(position()).toBe(`1 of 2`)
    expect(question()!.textContent).toBe(`D1`)
  })

  it(`forgets the chosen kind after the fallback, so a new row of it replaces nothing`, async () => {
    const rows = mixed()
    const dock = await mount({ rows })
    await act(() => chip(`manual`)!.click())
    await dock.set({ rows: [rows[0], rows[2]] })
    await dock.set({
      rows: [rows[0], rows[2], ask({ title: `M2`, kind: `manual`, since: ago(1) })],
    })
    expect(question()!.textContent).toBe(`D1`)
    expect(chip(`all`)!.checked).toBe(true)
  })

  it(`falls back to All while other kinds still wait`, async () => {
    const rows = [...mixed(), ask({ title: `B1`, kind: `blocked`, ask: false, since: ago(40) })]
    const dock = await mount({ rows })
    await act(() => chip(`manual`)!.click())
    await dock.set({ rows: [rows[0], rows[2], rows[3]] })
    expect(chip(`all`)!.checked).toBe(true)
    expect(position()).toBe(`1 of 3`)
  })

  it(`wraps Next on the last row and Previous on the first, in the list and in a filter`, async () => {
    await mount({ rows: mixed() })
    const previous = () => one(`decision-dock-previous`) as HTMLButtonElement
    const next = () => one(`decision-dock-next`) as HTMLButtonElement
    expect(previous().disabled).toBe(false)
    await act(() => previous().click())
    expect(position()).toBe(`3 of 3`)
    expect(next().disabled).toBe(false)
    await act(() => next().click())
    expect(position()).toBe(`1 of 3`)
    await act(() => chip(`decision`)!.click())
    await act(() => previous().click())
    expect(question()!.textContent).toBe(`D2`)
    await act(() => next().click())
    expect(question()!.textContent).toBe(`D1`)
  })
})

describe(`a new item`, () => {
  it(`announces a row of another kind with its badge and project`, async () => {
    const first = ask()
    const dock = await mount({ rows: [first], open: false })
    await dock.set({ rows: [first, ask({ kind: `manual`, project: `seed` })] })
    expect(announced()).toContain(`Manual step from`)
    expect(announced()).toContain(`seed`)
  })

  it(`keeps a collapsed dock collapsed, adds one to the count and is announced politely`, async () => {
    const first = ask({ title: `First` })
    const dock = await mount({ rows: [first], open: false })
    await focus(one(`outside`)!)
    await dock.set({ rows: [first, ask({ title: `Second`, kind: `question`, project: `seed` })] })
    expect(one(`dock-body`)).toBeNull()
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 2`)
    expect(announced()).toContain(`New question from`)
    expect(announced()).toContain(`seed`)
    expect(one(`decision-dock-announce`)!.getAttribute(`role`)).toBe(`status`)
    expect(document.activeElement).toBe(one(`outside`))
  })

  it(`leaves the item being read in place in an expanded dock`, async () => {
    const first = ask({ title: `First`, since: ago(60) })
    const dock = await mount({ rows: [first] })
    await dock.set({ rows: [first, ask({ title: `Newer`, since: ago(1) })] })
    expect(question()!.textContent).toBe(`First`)
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 2`)
    expect(announced()).toContain(`New decision from`)
  })
})

describe(`answering in the dock`, () => {
  it(`disables the card while the answer saves`, async () => {
    const row = ask()
    await mount({
      rows: [row],
      answering: new Map([[waitingKey(row), { row, pending: true, error: null }]]),
    })
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(`[data-e2e=dock-body] button`)]
      .filter((button) => button.textContent?.includes(`Ship today`))
    expect(buttons.length).toBe(1)
    expect(buttons[0].disabled).toBe(true)
  })

  it(`shows an answer's error in the dock and keeps the row`, async () => {
    const row = ask()
    await mount({
      rows: [row],
      answering: new Map([[waitingKey(row), failure(row)]]),
    })
    expect(one(`now-answer-error`)!.textContent).toContain(`Couldn't save the answer.`)
    expect(question()!.textContent).toBe(`Ship v2?`)
  })

  it(`reports a failed answer once when its card is not the one read, and keeps the row read`, async () => {
    const first = ask({ title: `First` })
    const second = ask({ title: `Second` })
    const failed: string[] = []
    const dock = await mount({
      rows: [first, second],
      onAnswerFailed: (row, error) => failed.push(`${row.title}: ${error}`),
    })
    await act(() => one(`decision-dock-next`)!.click())
    const answering = new Map([[waitingKey(first), failure(first)]])
    await dock.set({ answering })
    await dock.set({ now: NOW + 1 })
    expect(failed).toEqual([`First: Couldn't save the answer.`])
    expect(question()!.textContent).toBe(`Second`)
    expect(one(`now-answer-error`)).toBeNull()
    await act(() => one(`decision-dock-previous`)!.click())
    expect(one(`now-answer-error`)!.textContent).toContain(`Couldn't save the answer.`)
    // Answered again and failed again while the other row is read: said again.
    await act(() => one(`decision-dock-next`)!.click())
    await dock.set({ answering: new Map([[waitingKey(first), failure(first)]]) })
    expect(failed.length).toBe(2)
  })

  it(`reports a failed answer of a collapsed dock, and none for a card that shows it`, async () => {
    const row = ask()
    const failed: string[] = []
    const onAnswerFailed = (row: WaitingRow) => failed.push(row.title)
    const open = await mount({ rows: [row], onAnswerFailed })
    await open.set({ answering: new Map([[waitingKey(row), failure(row)]]) })
    expect(failed).toEqual([])
    await act(() => toggle().click())
    expect(failed).toEqual([])
    await open.set({ answering: new Map([[waitingKey(row), failure(row)]]) })
    expect(failed).toEqual([`Ship v2?`])
  })

  it(`reports no failure of a row the run's page shows, also once that page is left`, async () => {
    const other = `01900000-0000-7000-8000-0000000000f4`
    const mine = ask({ title: `This run` })
    const rows = [mine, ask({ title: `Other run`, runId: other })]
    const failed: string[] = []
    const answering = new Map([[waitingKey(mine), failure(mine)]])
    const dock = await mount({
      rows,
      skipRun: RUN,
      answering,
      onAnswerFailed: (row) => failed.push(row.title),
    })
    await dock.set({ skipRun: null })
    await dock.set({ now: NOW + 1 })
    expect(failed).toEqual([])
  })

  it(`shows why an Undo failed after the last answer, not "All answered.", and holds its button while in flight`, async () => {
    const row = ask()
    const dock = await mount({ rows: [row] })
    const status = { text: `Couldn't undo the answer.`, undo: true, failed: true }
    await dock.set({ rows: [], status, answeredHere: new Set([waitingKey(row)]) })
    expect(one(`now-answer-status`)!.textContent).toBe(`Couldn't undo the answer.`)
    await dock.set({ status: { ...status, busy: true } })
    expect(one(`now-answer-status`)!.textContent).toBe(`Couldn't undo the answer.`)
    expect((one(`now-answer-status-undo`) as HTMLButtonElement).disabled).toBe(true)
  })

  it(`says nothing elsewhere about two rows answered here that leave in one render`, async () => {
    const rows = [ask({ title: `First` }), ask({ title: `Second` }), ask({ title: `Third` })]
    const dock = await mount({ rows })
    await dock.set({
      rows: [rows[2]],
      answeredHere: new Set([waitingKey(rows[0]), waitingKey(rows[1])]),
    })
    expect(dock.calls.elsewhere).toBe(0)
    expect(question()!.textContent).toBe(`Third`)
  })

  it(`lets a row answered elsewhere leave with "Answered elsewhere."`, async () => {
    const first = ask({ title: `First` })
    const second = ask({ title: `Second` })
    const dock = await mount({ rows: [first, second], open: false })
    await dock.set({ rows: [second] })
    expect(dock.calls.elsewhere).toBe(1)
    expect(announced()).toBe(`Answered elsewhere.`)
    await act(() => toggle().click())
    expect(question()!.textContent).toBe(`Second`)
  })

  it(`says nothing about a row its run's page now skips, which still waits`, async () => {
    const other = `01900000-0000-7000-8000-0000000000f2`
    const rows = [ask({ title: `This run` }), ask({ title: `Other run`, runId: other })]
    const dock = await mount({ rows, open: false })
    await dock.set({ skipRun: RUN })
    expect(dock.calls.elsewhere).toBe(0)
    expect(announced()).toBe(``)
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 1`)
    await act(() => toggle().click())
    expect(question()!.textContent).toBe(`Other run`)
  })

  it(`does not announce a skipped run's rows as new when its page is left`, async () => {
    const other = `01900000-0000-7000-8000-0000000000f3`
    const rows = [ask({ title: `This run` }), ask({ title: `Other run`, runId: other })]
    const dock = await mount({ rows, skipRun: RUN, open: false })
    await dock.set({ skipRun: null })
    expect(announced()).toBe(``)
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 2`)
  })

  it(`keeps rows readable offline and disables answering with the offline words`, async () => {
    await mount({ online: false })
    expect(question()!.textContent).toBe(`Ship v2?`)
    expect(one(`decision-dock-offline`)!.textContent).toContain(
      `You're offline. You can answer once you're back online.`,
    )
    const choose = [...document.querySelectorAll<HTMLButtonElement>(`[data-e2e=dock-body] button`)]
      .find((button) => button.textContent?.includes(`Ship today`))!
    expect(choose.disabled).toBe(true)
  })

  it(`says "All answered." with Undo after the last answer, then hides and gives focus back`, async () => {
    const row = ask()
    const dock = await mount({ rows: [row] })
    await focus(one(`outside`)!)
    await focus(question()!)
    const offer = { text: `Answer saved.`, undo: true }
    await dock.set({ rows: [], status: offer, answeredHere: new Set([waitingKey(row)]) })
    const line = one(`now-answer-status`)!
    expect(line.textContent).toBe(`All answered.`)
    expect(document.activeElement).toBe(line)
    await act(() => one(`now-answer-status-undo`)!.click())
    expect(dock.calls.undos).toBe(1)
    // Undo kept the line; the offer ends here without it, and the dock goes.
    await focus(line)
    await dock.set({ status: null })
    expect(one(`dock`)).toBeNull()
    expect(document.activeElement).toBe(one(`outside`))
  })

  it(`badges the toggle with the count, and shows no "0" badge beside "All answered."`, async () => {
    const rows = [ask({ title: `First` }), ask({ title: `Second` })]
    const dock = await mount({ rows })
    expect(toggle().textContent).toBe(`Needs your answer2`)
    expect(toggle().getAttribute(`aria-label`)).toBe(`Needs your answer: 2`)
    await focus(question()!)
    const offer = { text: `Answer saved.`, undo: true }
    await dock.set({ rows: [], status: offer, answeredHere: new Set([waitingKey(rows[1])]) })
    expect(one(`now-answer-status`)!.textContent).toBe(`All answered.`)
    // No badge: the toggle reads, and is named, just "Needs your answer".
    expect(toggle().textContent).toBe(`Needs your answer`)
    expect(toggle().getAttribute(`aria-label`)).toBeNull()
  })

  it(`stays while the last answer saves, then says "All answered." with Undo`, async () => {
    const row = ask()
    const dock = await mount({ rows: [row] })
    await focus(question()!)
    await dock.set({ rows: [], saving: true, answeredHere: new Set([waitingKey(row)]) })
    expect(one(`decision-dock`)).not.toBeNull()
    await dock.set({ saving: false, status: { text: `Answer saved.`, undo: true } })
    expect(one(`now-answer-status`)!.textContent).toBe(`All answered.`)
    expect(document.activeElement).toBe(one(`now-answer-status`))
  })

  it(`gives focus to the page's h1 when what had it before the dock is gone`, async () => {
    const row = ask()
    const dock = await mount({ rows: [row] })
    await focus(question()!)
    await dock.set({
      rows: [],
      status: { text: `Answer saved.`, undo: true },
      answeredHere: new Set([waitingKey(row)]),
    })
    await dock.set({ status: null })
    expect(document.activeElement?.tagName).toBe(`H1`)
  })

  it(`moves focus to the next item after an answer`, async () => {
    const first = ask({ title: `First` })
    const second = ask({ title: `Second` })
    const dock = await mount({ rows: [first, second] })
    await focus(question()!)
    await press(`1`, question()!)
    expect(dock.calls.answers).toEqual([{ title: `First`, answer: { option: 0 } }])
    await dock.set({
      rows: [second],
      status: { text: `Answer saved.`, undo: true },
      answeredHere: new Set([waitingKey(first)]),
    })
    expect(question()!.textContent).toBe(`Second`)
    expect(document.activeElement).toBe(question())
    expect(one(`now-answer-status`)!.textContent).toBe(`Answer saved.`)
  })

  it(`answers only the selected manual step on e as focus enters after a refresh`, async () => {
    const first = ask({ title: `First`, kind: `manual`, options: [] })
    const step = ask({ title: `Step`, kind: `manual`, options: [] })
    const dock = await mount({ rows: [first, step] })
    await act(() => one(`decision-dock-next`)!.click())
    await focus(one(`outside`)!)
    await dock.set({ rows: [ask({ since: ago(1) }), first, { ...step }] })
    expect(question()!.textContent).toBe(`Step`)
    await press(`e`, document.activeElement!)
    expect(dock.calls.answers).toEqual([])

    // Press before the focus change has rendered.
    question()!.focus()
    await press(`e`, document.activeElement!)
    expect(dock.calls.answers).toEqual([{ title: `Step`, answer: {} }])
  })

  it(`ignores e in a manual note, with shortcuts off or while saving`, async () => {
    const row = ask({ kind: `manual`, options: [] })
    const dock = await mount({ rows: [row] })
    await type(`Wait`)
    await focus(document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!)
    await press(`e`, document.activeElement!)
    await dock.set({ singleKeys: false })
    await focus(question()!)
    await press(`e`, document.activeElement!)
    await dock.set({
      singleKeys: true,
      answering: new Map([[waitingKey(row), { row, pending: true, error: null }]]),
    })
    await press(`e`, document.activeElement!)
    expect(dock.calls.answers).toEqual([])
  })

  it(`marks a manual step done with e, and answers a question with its typed text, trimmed`, async () => {
    const step = ask({ title: `Step`, kind: `manual`, options: [], context: `` })
    const typed = ask({ title: `Typed`, kind: `question`, options: [] })
    const dock = await mount({ rows: [step, typed] })
    await focus(question()!)
    await press(`e`, question()!)
    await dock.set({ rows: [typed] })
    const field = document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!
    await act(() => {
      field.value = `  Use Postgres  `
      field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    const send = [...document.querySelectorAll(`[data-e2e=dock-body] button`)].find((button) =>
      button.textContent?.includes(`Send answer`)
    )!
    await act(() => (send as HTMLElement).click())
    expect(dock.calls.answers).toEqual([
      { title: `Step`, answer: {} },
      { title: `Typed`, answer: { note: `Use Postgres` } },
    ])
  })

  /** Types `value` in the card's note field, opening it first where it is folded. */
  const type = async (value: string) => {
    const note = () => document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)
    if (!note()) {
      const open = [...document.querySelectorAll(`[data-e2e=dock-body] button`)].find((button) =>
        button.textContent?.includes(`Add a note`)
      )!
      await act(() => (open as HTMLElement).click())
    }
    const field = note()!
    await act(() => {
      field.value = value
      field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
  }

  it(`keeps the question and the typed note when the same blocked row is read again`, async () => {
    const row = ask({ title: `Blocked`, kind: `blocked`, ask: false, askId: null, options: [] })
    const dock = await mount({ rows: [row] })
    await type(`Half a note`)
    await dock.set({ rows: [{ ...row, title: `Renamed` }] })
    expect(question()!.textContent).toBe(`Renamed`)
    expect(document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)?.value)
      .toBe(`Half a note`)
    expect(dock.calls.elsewhere).toBe(0)
  })

  const body = () => one(`dock-body`)!.textContent!
  const COMMENT = `Posts it as a comment on ${isolate(`acme/ringmaster#191`)}.`
  const FILE = `Files your note as a new issue in ${isolate(`ringmaster`)}.`
  const LOCAL = `Stays here. Nothing goes to GitHub.`

  it(`says nothing is posted on an outsider's item, note or not, and offers Mark done`, async () => {
    const dock = await mount({ rows: [] })
    for (const issue of [`acme/ringmaster#191`, null]) {
      await dock.set({ rows: [ask({ kind: `outside`, options: [], context: ``, issue })] })
      await type(`Try a cache`)
      expect(body()).toContain(`Nothing is posted on an outsider's item.`)
      expect(body()).toContain(`Mark done`)
      expect(body()).not.toContain(`comment on`)
      expect(body()).not.toContain(`new issue`)
      expect(body()).not.toContain(LOCAL)
    }
  })

  it(`says the answer is posted as a comment when the ask has an issue, note or not`, async () => {
    const dock = await mount({ rows: [] })
    for (const kind of [`question`, `decision`, `blocked`] as const) {
      await dock.set({ rows: [ask({ kind, options: [] })] })
      expect(body()).toContain(COMMENT)
      await type(`Try a cache`)
      expect(body()).toContain(COMMENT)
      expect(body()).not.toContain(`new issue`)
    }
    await dock.set({ rows: [ask({ kind: `manual`, options: [], context: `` })] })
    expect(body()).toContain(COMMENT)
  })

  it(`says a typed note is filed as a new issue when the ask has none, as the note appears`, async () => {
    const dock = await mount({ rows: [] })
    for (const kind of [`question`, `decision`] as const) {
      await dock.set({ rows: [ask({ kind, options: [], issue: null })] })
      expect(body()).toContain(LOCAL)
      await type(`  Try a cache  `)
      expect(body()).toContain(FILE)
      await type(`   `)
      expect(body()).toContain(LOCAL)
      expect(body()).not.toContain(`new issue`)
    }
  })

  it(`says a decision with options and no issue stays here until a note is typed`, async () => {
    await mount({ rows: [ask({ issue: null })] })
    expect(body()).toContain(LOCAL)
  })

  it(`says an injection report stays here, with or without an issue`, async () => {
    const dock = await mount({ rows: [] })
    for (const issue of [`acme/ringmaster#191`, null]) {
      await dock.set({ rows: [ask({ kind: `injection`, options: [], context: ``, issue })] })
      await type(`Try a cache`)
      expect(body()).toContain(LOCAL)
      expect(body()).not.toContain(`comment on`)
      expect(body()).not.toContain(`new issue`)
    }
  })

  const INCLUDED = `Includes the note you typed.`
  const buttons =
    () => [...document.querySelectorAll<HTMLButtonElement>(`[data-e2e=dock-body] section button`)]
  const button = (text: string) => buttons().find((each) => each.textContent!.includes(text))!

  it(`says a typed note goes with an option, also once the note is collapsed (#2473)`, async () => {
    const dock = await mount({ rows: [ask()] })
    expect(body()).not.toContain(INCLUDED)
    await type(`Ping ops first`)
    await act(() => button(`Add a note`).click())
    expect(document.querySelector(`[data-e2e=dock-body] textarea`)).toBeNull()
    const option = button(`Wait`)
    const described = document.getElementById(option.getAttribute(`aria-describedby`)!)!
    expect(described.textContent).toBe(`${INCLUDED} ${COMMENT}`)
    await act(() => option.click())
    expect(dock.calls.answers).toEqual([
      { title: `Ship v2?`, answer: { option: 1, note: `Ping ops first` } },
    ])
  })

  it(`says a note kept from before goes with the answer, and nothing about a blank one or an open answer`, async () => {
    const kept = ask()
    const dock = await mount({
      rows: [kept],
      notes: { get: () => `Kept`, set: () => {} },
    })
    expect(body()).toContain(INCLUDED)
    await type(`   `)
    expect(body()).not.toContain(INCLUDED)
    await dock.set({ rows: [ask({ kind: `question`, options: [] })], notes: undefined })
    await type(`Use Postgres`)
    expect(body()).not.toContain(INCLUDED)
  })

  it(`names the 2,000-character limit in the field's label`, async () => {
    const dock = await mount({ rows: [] })
    const label = () => document.querySelector(`[data-e2e=dock-body] label`)!.textContent
    await dock.set({ rows: [ask()] })
    await type(`a`)
    expect(label()).toBe(`Note or your own answer (up to 2,000 characters)`)
    await dock.set({ rows: [ask({ kind: `question`, options: [] })] })
    expect(label()).toBe(`Your answer (up to 2,000 characters)`)
    await dock.set({ rows: [ask({ kind: `manual`, options: [] })] })
    await type(`a`)
    expect(label()).toBe(`Note (up to 2,000 characters)`)
  })

  const TOO_LONG = `Too long to send. Shorten it to 2,000 characters or fewer.`
  const full = `a\n`.repeat(999) + `bc`

  it(`takes 2,000 characters after trimming, and blocks 2,001 by mouse and keyboard`, async () => {
    const dock = await mount({ rows: [ask()] })
    await type(`  ${full}x\n`)
    expect(document.querySelector(`[data-e2e=dock-body] [role=alert]`)!.textContent).toBe(TOO_LONG)
    expect(body()).toContain(`2,001 / 2,000`)
    for (const text of [`Ship today`, `Wait`, `Send own answer`]) {
      expect(button(text).disabled).toBe(true)
      await act(() => button(text).click())
    }
    await focus(question()!)
    await press(`1`, question()!)
    const field = document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!
    await focus(field)
    await press(`Enter`, field, { ctrlKey: true })
    expect(dock.calls.answers).toEqual([])
    // Shortened, the same keys answer.
    await type(`  ${full}\n`)
    expect(body()).not.toContain(TOO_LONG)
    await press(`Enter`, field, { ctrlKey: true })
    await focus(question()!)
    await press(`1`, question()!)
    expect(dock.calls.answers.map((each) => each.answer)).toEqual([
      { note: full },
      { option: 0, note: full },
    ])
  })

  it(`blocks Mark done with an overlong note kept from before, also while it is collapsed`, async () => {
    const dock = await mount({
      rows: [ask({ kind: `manual`, options: [] })],
      notes: { get: () => `${full}x`, set: () => {} },
    })
    await act(() => button(`Add a note`).click())
    expect(body()).toContain(TOO_LONG)
    expect(button(`Mark done`).disabled).toBe(true)
    await focus(question()!)
    await press(`e`, question()!)
    expect(dock.calls.answers).toEqual([])
  })
})

describe(`the dock's state and keys`, () => {
  it(`does not move on j typed in the note field`, async () => {
    await mount({
      rows: [ask({ kind: `question`, options: [] }), ask({ title: `Second`, kind: `question` })],
    })
    const field = document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!
    await focus(field)
    await press(`j`, field)
    expect(one(`decision-dock-position`)!.textContent).toBe(`1 of 2`)
  })

  it(`expands and focuses the question on Answer next (a)`, async () => {
    const dock = await mount({ open: false })
    await dock.set({ focusRequest: { key: null } })
    expect(dock.calls.opened).toEqual([true])
    expect(document.activeElement).toBe(question())
  })

  describe(`a request while the dock is open`, () => {
    const blinking = () => one(`dock`)!.querySelector(`.outline-accent-600`) !== null

    it(`keeps it open, focuses the question and blinks the panel for about a second`, async () => {
      using time = new FakeTime()
      const dock = await mount({ rows: [ask(), ask({ title: `Second` })] })
      await focus(toggle())
      await dock.set({ focusRequest: { key: null } })
      expect(dock.calls.opened).toEqual([])
      expect(document.activeElement).toBe(question())
      expect(blinking()).toBe(true)
      // A repeat press restarts the time: the first one's end does not clear the second's blink.
      await act(() => time.tickAsync(600))
      await dock.set({ focusRequest: { key: null } })
      await act(() => time.tickAsync(600))
      expect(blinking()).toBe(true)
      await act(() => time.tickAsync(600))
      expect(blinking()).toBe(false)
    })

    it(`shows an outline whose colour fades out by a transition, never an animation, only where motion is welcome`, async () => {
      const dock = await mount()
      const panel = () => one(`dock`)!.querySelector(`[class*="outline-color"]`)!
      expect(panel().className).toContain(`motion-safe:transition-[outline-color]`)
      expect(panel().className).toContain(`outline-transparent`)
      await dock.set({ focusRequest: { key: null } })
      const classes = panel().className
      expect(classes).toContain(`outline-2`)
      expect(classes).toContain(`outline-accent-600`)
      expect(classes).not.toContain(`outline-transparent`)
      expect(classes).not.toContain(`animate-`)
    })

    it(`does not blink a collapsed dock it expands`, async () => {
      const dock = await mount({ open: false })
      await dock.set({ focusRequest: { key: null } })
      expect(blinking()).toBe(false)
    })

    it(`does nothing while no row waits`, async () => {
      const dock = await mount({ rows: [] })
      await dock.set({ focusRequest: { key: null } })
      expect([dock.calls.opened, one(`dock`)]).toEqual([[], null])
    })
  })

  describe(`a request for one row`, () => {
    const rows = [
      ask({ title: `Third`, since: ago(10) }),
      ask({ title: `Second`, since: ago(20), kind: `manual`, options: [] }),
      ask({ title: `First`, since: ago(30) }),
    ]

    it(`opens a collapsed dock on that row and focuses its question`, async () => {
      const dock = await mount({ rows, open: false })
      await dock.set({ focusRequest: { key: waitingKey(rows[2]) } })
      expect(dock.calls.opened).toEqual([true])
      expect([question()?.textContent, document.activeElement]).toEqual([`First`, question()])
    })

    it(`moves an open dock to that row, and to All when its kind is filtered out`, async () => {
      const dock = await mount({ rows })
      await act(() => one(`decision-dock-filter-manual`)!.click())
      expect(question()?.textContent).toBe(`Second`)
      await dock.set({ focusRequest: { key: waitingKey(rows[0]) } })
      expect(question()?.textContent).toBe(`Third`)
      expect((one(`decision-dock-filter-all`) as HTMLInputElement).checked).toBe(true)
    })

    it(`changes nothing for a row that no longer waits`, async () => {
      const dock = await mount({ rows })
      await dock.set({ focusRequest: { key: waitingKey(ask()) } })
      expect([question()?.textContent, document.activeElement === question()]).toEqual([
        `Third`,
        false,
      ])
      expect(one(`dock`)!.querySelector(`.outline-accent-600`)).toBeNull()
    })
  })

  it(`collapses on Escape in an empty note and puts focus on the toggle`, async () => {
    const dock = await mount({ rows: [ask({ kind: `question`, options: [] })] })
    const field = document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!
    await focus(field)
    await press(`Escape`, field)
    expect(dock.calls.opened).toEqual([false])
    expect(one(`dock-body`)).toBeNull()
    expect(document.activeElement).toBe(toggle())
  })

  it(`stays open on Escape in a note with text in it`, async () => {
    const dock = await mount({ rows: [ask({ kind: `question`, options: [] })] })
    const field = document.querySelector<HTMLTextAreaElement>(`[data-e2e=dock-body] textarea`)!
    await focus(field)
    field.value = `Not yet`
    await press(`Escape`, field)
    expect(dock.calls.opened).toEqual([])
    expect(one(`dock-body`)).not.toBeNull()
  })

  it(`has one collapse control, the toggle, which keeps focus after collapsing`, async () => {
    const dock = await mount()
    // The header draws no second collapse button beside the toggle's own arrow.
    expect(one(`decision-dock-collapse`)).toBeNull()
    expect(document.querySelector(`[data-e2e=dock] [aria-label="Collapse"]`)).toBeNull()
    expect(toggle().getAttribute(`aria-expanded`)).toBe(`true`)
    await focus(toggle())
    await act(() => toggle().click())
    expect(dock.calls.opened).toEqual([false])
    expect(one(`dock-body`)).toBeNull()
    expect(document.activeElement).toBe(toggle())
  })
})
