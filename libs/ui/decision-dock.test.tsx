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
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import { needsYouCount, waitingKey, type WaitingRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  DecisionDock,
  type DecisionDockProps,
  dockOnPage,
  dockRows,
  dockVisible,
} from "./decision-dock.tsx"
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
        answering={null}
        status={null}
        answeredKey={null}
        onAnswer={(row, answer) => calls.answers.push({ title: row.title, answer })}
        onUndo={() => calls.undos++}
        onAnsweredElsewhere={() => calls.elsewhere++}
        singleKeys
        focusRequest={0}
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
const announced = () => one(`decision-dock-announce`)?.textContent ?? ``

async function press(key: string, target: Element = document.body) {
  await act(() => {
    target.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        bubbles: true,
        cancelable: true,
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

  it(`keeps blocked and outside-author rows out of the dock, while the rail's count keeps them`, () => {
    const rows = [
      ask({ title: `Blocked`, kind: `blocked`, ask: false, askId: null }),
      ask({ title: `Outside`, kind: `outside` }),
      ask({ title: `Decide`, since: ago(10) }),
      ask({ title: `Asked`, kind: `question`, since: ago(30) }),
      ask({ title: `Done`, answer: { id: `x` } as WaitingRow[`answer`] }),
    ]
    expect(dockRows(rows).map((row) => row.title)).toEqual([`Asked`, `Decide`])
    const overview = { waiting: { rows }, banner: {} } as Parameters<typeof needsYouCount>[0]
    expect(needsYouCount(overview)).toBe(4)
  })

  it(`skips the rows of the run whose page is open, which that page answers in place`, () => {
    const other = `01900000-0000-7000-8000-0000000000f1`
    const rows = [ask({ title: `This run` }), ask({ title: `Other run`, runId: other })]
    expect(dockRows(rows, RUN).map((row) => row.title)).toEqual([`Other run`])
  })

  it(`is on every page but Now`, () => {
    expect(dockOnPage(`/`)).toBe(false)
    for (const path of [`/projects`, `/runs`, `/runs/${RUN}`, `/spend`, `/limits`]) {
      expect(dockOnPage(path)).toBe(true)
    }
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
})

describe(`a new item`, () => {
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
    await mount({ rows: [row], answering: { key: waitingKey(row), pending: true, error: null } })
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(`[data-e2e=dock-body] button`)]
      .filter((button) => button.textContent?.includes(`Ship today`))
    expect(buttons.length).toBe(1)
    expect(buttons[0].disabled).toBe(true)
  })

  it(`shows an answer's error in the dock and keeps the row`, async () => {
    const row = ask()
    await mount({
      rows: [row],
      answering: { key: waitingKey(row), pending: false, error: `Couldn't save the answer.` },
    })
    expect(one(`now-answer-error`)!.textContent).toContain(`Couldn't save the answer.`)
    expect(question()!.textContent).toBe(`Ship v2?`)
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
    await dock.set({ rows: [], status: offer, answeredKey: waitingKey(row) })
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
    await dock.set({ rows: [], status: offer, answeredKey: waitingKey(rows[1]) })
    expect(one(`now-answer-status`)!.textContent).toBe(`All answered.`)
    // No badge: the toggle reads, and is named, just "Needs your answer".
    expect(toggle().textContent).toBe(`Needs your answer`)
    expect(toggle().getAttribute(`aria-label`)).toBeNull()
  })

  it(`stays while the last answer saves, then says "All answered." with Undo`, async () => {
    const row = ask()
    const dock = await mount({ rows: [row] })
    await focus(question()!)
    await dock.set({ rows: [], saving: true, answeredKey: waitingKey(row) })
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
      answeredKey: waitingKey(row),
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
      answeredKey: waitingKey(first),
    })
    expect(question()!.textContent).toBe(`Second`)
    expect(document.activeElement).toBe(question())
    expect(one(`now-answer-status`)!.textContent).toBe(`Answer saved.`)
  })
})

describe(`the dock's state and keys`, () => {
  it(`expands and focuses the question on Answer next (a)`, async () => {
    const dock = await mount({ open: false })
    await dock.set({ focusRequest: 1 })
    expect(dock.calls.opened).toEqual([true])
    expect(document.activeElement).toBe(question())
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
